// Candidate history and test assignment (see CANDIDATE HISTORY in worker.js).
// Same approach as qa.test.mjs: the real worker.js in-process, a fake KV, and
// outbound calls stubbed. Run with:  node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHmac } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { adminCookie } from "./signed-in.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ADMIN_HASH = "b".repeat(64);
const ADMIN_COOKIE = await adminCookie(ADMIN_HASH);

const src = await readFile(path.join(HERE, "..", "worker.js"), "utf8");
const dir = await mkdtemp(path.join(tmpdir(), "mock-hist-"));
await writeFile(path.join(dir, "worker.mjs"), src);
for (const f of ["auth.js", "marking.js", "report.js", "backup.js"]) await writeFile(path.join(dir, f), await readFile(path.join(HERE, "..", f), "utf8"));
const worker = (await import(pathToFileURL(path.join(dir, "worker.mjs")).href)).default;

globalThis.fetch = async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });

const BOT = "unit-test-placeholder";
function launchData(id) {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: "Ali" }) });
  const text = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => k + "=" + v).join("\n");
  p.set("hash", createHmac("sha256", createHmac("sha256", "WebAppData").update(BOT).digest()).update(text).digest("hex"));
  return p.toString();
}

function makeEnv(seed = {}) {
  const store = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
  const pending = [];
  return {
    MOCK_DB: {
      store,
      async get(k, type) { const raw = store.get(k); if (raw == null) return null; return type === "json" ? JSON.parse(raw) : raw; },
      async put(k, v) { store.set(k, String(v)); },
      async delete(k) { store.delete(k); },
      async list({ prefix = "" } = {}) { return { keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; },
    },
    ADMIN_PASSWORD_HASH: ADMIN_HASH,
    GAS_SECRET: "t",
    BOT_TOKEN: BOT,
    __docDelay: 0,
    __ctx: { waitUntil(p) { pending.push(Promise.resolve(p).catch(() => {})); }, passThroughOnException() {} },
    async drain() { while (pending.length) await Promise.all(pending.splice(0)); },
  };
}

async function call(env, method, p, body, headers = {}) {
  const init = { method, headers: { "Content-Type": "application/json", ...headers } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await worker.fetch(new Request("https://app.test" + p, init), env, env.__ctx);
  const text = await res.text();
  await env.drain();
  let json = null;
  try { json = JSON.parse(text); } catch (e) {}
  return { status: res.status, json };
}

const CATALOG = Array.from({ length: 12 }, (_, i) => ({ id: "test-" + (i + 1), title: "Test " + (i + 1) }));
// Only somebody on the registration list gets a test, so each one is registered first.
const register = async (env, cn) => {
  const regs = (await env.MOCK_DB.get("Registrations", "json")) || [], old = ((await env.MOCK_DB.get("CandidateLedger", "json")) || {})[cn] || {};
  if (/^\d{6}$/.test(cn) && !regs.some((r) => r.CandidateNumber === cn)) await env.MOCK_DB.put("Registrations", JSON.stringify([...regs, { CandidateNumber: cn, Name: old.n || "", Phone: old.p || "", Confirmed: true }]));
};
const ask = (env, cn) => call(env, "POST", "/api/tests/assign", { candidateNumber: cn });
const assign = async (env, cn) => { await register(env, cn); return ask(env, cn); };
const submit = (env, cn, testId, when) => call(env, "POST", "/api/results/submit", {
  CandidateNumber: cn, Name: "Ali", Listening: "6.5", Reading: "7", TestID: testId, Timestamp: when,
});

// Old number 100001 (last cycle, in the ledger) and new number 100002 (this
// cycle's roster) belong to the same phone.
function seeded(extra = {}) {
  return makeEnv(Object.assign({
    TestCatalog: CATALOG,
    CandidateLedger: { 100001: { p: "901234567", n: "Ali Valiyev", d: "2026-11-01" } },
    Registrations: [{ CandidateNumber: "100002", Name: "Ali Valiyev", Phone: "+998 90 123 45 67", Confirmed: true }],
  }, extra));
}

test("a returning student never gets a test they took under an earlier number", async () => {
  const env = seeded();
  await submit(env, "100001", "test-3", "2026-11-01T08:00:00Z");
  for (let i = 0; i < 30; i++) {
    const env2 = seeded({ TestHistory: JSON.parse(env.MOCK_DB.store.get("TestHistory")) });
    const r = await assign(env2, "100002");
    assert.equal(r.status, 200);
    assert.notEqual(r.json.testId, "test-3");
    assert.equal(r.json.repeat, false);
  }
});

test("asking again for the same number returns the same test until it is submitted", async () => {
  const env = seeded();
  const a = await assign(env, "100002");
  const b = await assign(env, "100002");
  assert.equal(b.json.testId, a.json.testId);
  assert.equal(b.json.reused, true);
  await submit(env, "100002", a.json.testId, new Date().toISOString());
  const c = await assign(env, "100002");
  assert.notEqual(c.json.testId, a.json.testId);
});

test("a started but unsubmitted test counts as seen once the hold has passed", async () => {
  const old = Date.now() - 13 * 3600 * 1000;
  const env = seeded({ TestAssignments: { "p:901234567": [{ testId: "test-5", cn: "100002", at: old }] } });
  for (let i = 0; i < 20; i++) {
    const r = await assign(env, "100002");
    assert.notEqual(r.json.testId, "test-5");
    await submit(env, "100002", r.json.testId, new Date(Date.now() + i * 1000).toISOString());
    if (i >= 9) break; // 11 of 12 seen now (test-5 + 10)
  }
});

test("with the bank used up, the test taken longest ago comes back, never one of the last 10", async () => {
  const env = seeded();
  // Take all 12 in a known order, one day apart: test-1 oldest ... test-12 newest.
  for (let i = 1; i <= 12; i++) await submit(env, "100002", "test-" + i, new Date(Date.UTC(2026, 0, i)).toISOString());
  const r = await assign(env, "100002");
  assert.equal(r.json.testId, "test-1");
  assert.equal(r.json.repeat, true);
  assert.equal(r.json.windowTooLarge, false);
});

test("a bank no bigger than the window still assigns, oldest first, and says so", async () => {
  const env = seeded({ TestCatalog: CATALOG.slice(0, 3) });
  for (let i = 1; i <= 3; i++) await submit(env, "100002", "test-" + i, new Date(Date.UTC(2026, 0, i)).toISOString());
  const r = await assign(env, "100002");
  assert.equal(r.json.testId, "test-1");
  assert.equal(r.json.windowTooLarge, true);
});

test("neighbours with no history are spread over the bank", async () => {
  const regs = Array.from({ length: 24 }, (_, i) => ({ CandidateNumber: String(200001 + i), Phone: "9000000" + String(i).padStart(2, "0"), Confirmed: true }));
  const env = seeded({ Registrations: regs });
  const got = new Set();
  for (const r of regs) got.add((await assign(env, r.CandidateNumber)).json.testId);
  assert.ok(got.size >= 6, "only " + got.size + " different tests for 24 students");
});

test("assign refuses bad numbers and an empty bank", async () => {
  assert.equal((await assign(seeded(), "12")).status, 400);
  assert.equal((await assign(seeded({ TestCatalog: [] }), "100002")).status, 503);
});

// The candidate's own history is shown inside Telegram, where the phone is proven.
const chat = (env) => call(env, "POST", "/api/tg/state", {}, { "X-Telegram-Init-Data": launchData(11) });

test("history covers every number of the person who proved the phone, and nobody else's", async () => {
  const env = seeded();
  await submit(env, "100001", "test-3", "2026-11-01T08:00:00Z");
  await submit(env, "100002", "test-7", "2026-12-01T08:00:00Z");
  assert.equal((await call(env, "GET", "/api/history?cn=100002&phone=901234567")).status, 400, "the open lookup is gone");
  assert.deepEqual((await chat(env)).json.results, []);
  env.MOCK_DB.store.set("tg:11", JSON.stringify({ p: "901234567", g: [] }));
  const r = await chat(env);
  assert.deepEqual(r.json.results.map((x) => x.testId), ["test-7", "test-3"]);
  assert.equal(r.json.results[1].test, "Test 3");
  assert.equal(r.json.stats.tests, 2);
  assert.equal(r.json.stats.Listening.average, 6.5);
});

test("history survives the Results list being emptied", async () => {
  const env = seeded();
  await submit(env, "100002", "test-2", "2026-12-01T08:00:00Z");
  env.MOCK_DB.store.set("Results", "[]");
  env.MOCK_DB.store.set("tg:11", JSON.stringify({ p: "901234567", g: [] }));
  assert.equal((await chat(env)).json.results.length, 1);
  const a = await assign(env, "100002");
  assert.notEqual(a.json.testId, "test-2");
});

test("organizers see who took which test; the view needs the admin hash", async () => {
  const env = seeded();
  await submit(env, "100001", "test-3", "2026-11-01T08:00:00Z");
  await assign(env, "100002");
  assert.equal((await call(env, "GET", "/api/admin/candidates")).status, 403);
  const r = await call(env, "GET", "/api/admin/candidates", undefined, { Cookie: ADMIN_COOKIE });
  assert.equal(r.status, 200);
  assert.equal(r.json.people.length, 1);
  const p = r.json.people[0];
  assert.deepEqual(p.numbers.sort(), ["100001", "100002"]);
  assert.equal(p.results[0].testId, "test-3");
  assert.equal(p.pending.length, 1);
  assert.equal(p.testsLeft, 10);
  assert.equal(r.json.tests.find((t) => t.id === "test-3").taken, 1);
});

test("only a number that is registered now gets a test", async () => {
  const env = makeEnv({
    TestCatalog: [{ id: "test-1", title: "Test 1" }],
    CandidateLedger: { 100009: { p: "901112233", n: "Last Month" } },
    Registrations: [
      { CandidateNumber: "100001", Name: "In Now", Phone: "901111111", Confirmed: true },
      { CandidateNumber: "100002", Name: "Only Held", Phone: "902222222", PendingSince: new Date().toISOString() },
      { CandidateNumber: "100003", Name: "Moving Seat", Phone: "903333333", PendingSince: new Date().toISOString(), Before: { Session: "09:00" } },
    ],
  });
  const got = async (cn) => { const r = await ask(env, cn); return [r.status, r.json.error || r.json.testId]; };
  assert.deepEqual(await got("100001"), [200, "test-1"]);
  assert.deepEqual(await got("100003"), [200, "test-1"]);
  for (const cn of ["100002", "100009", "123456"]) assert.deepEqual(await got(cn), [403, "NOT_REGISTERED"], cn);
  const kept = JSON.stringify(await env.MOCK_DB.get("TestAssignments", "json"));
  assert.ok(!/123456|100009|902222222/.test(kept), "nothing is written for a refused number");
});

test("the list for test PCs has a tag for each registered number and nothing that identifies anybody", async () => {
  const env = makeEnv({ Registrations: [
    { CandidateNumber: "100001", Name: "In Now", Phone: "901111111", Confirmed: true },
    { CandidateNumber: "100004", Name: "Also In", Phone: "904444444", Confirmed: true },
    { CandidateNumber: "100002", Name: "Only Held", Phone: "902222222", PendingSince: new Date().toISOString() },
  ] });
  const { status, json } = await call(env, "GET", "/api/tests/candidates");
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(json).sort(), ["at", "ok", "tags"]);
  // The same tags as platform/src/roster.js in IELTS-BUILDER: a change here must be made there.
  assert.deepEqual(json.tags, [7220, 10965]);
});
