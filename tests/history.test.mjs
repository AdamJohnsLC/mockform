// Candidate history and test assignment (see CANDIDATE HISTORY in worker.js).
// Same approach as qa.test.mjs: the real worker.js in-process, a fake KV, and
// outbound calls stubbed. Run with:  node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ADMIN_HASH = "b".repeat(64);

const src = await readFile(path.join(HERE, "..", "worker.js"), "utf8");
const dir = await mkdtemp(path.join(tmpdir(), "mock-hist-"));
await writeFile(path.join(dir, "worker.mjs"), src);
const worker = (await import(pathToFileURL(path.join(dir, "worker.mjs")).href)).default;

globalThis.fetch = async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });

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
const assign = (env, cn) => call(env, "POST", "/api/tests/assign", { candidateNumber: cn });
const submit = (env, cn, testId, when) => call(env, "POST", "/api/results/submit", {
  CandidateNumber: cn, Name: "Ali", Listening: "6.5", Reading: "7", TestID: testId, Timestamp: when,
});

// Old number 100001 (last cycle, in the ledger) and new number 100002 (this
// cycle's roster) belong to the same phone.
function seeded(extra = {}) {
  return makeEnv(Object.assign({
    TestCatalog: CATALOG,
    CandidateLedger: { 100001: { p: "901234567", n: "Ali Valiyev", d: "2026-11-01" } },
    Registrations: [{ CandidateNumber: "100002", Name: "Ali Valiyev", Phone: "+998 90 123 45 67" }],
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
  const regs = Array.from({ length: 24 }, (_, i) => ({ CandidateNumber: String(200001 + i), Phone: "9000000" + String(i).padStart(2, "0") }));
  const env = seeded({ Registrations: regs });
  const got = new Set();
  for (const r of regs) got.add((await assign(env, r.CandidateNumber)).json.testId);
  assert.ok(got.size >= 6, "only " + got.size + " different tests for 24 students");
});

test("assign refuses bad numbers and an empty bank", async () => {
  assert.equal((await assign(seeded(), "12")).status, 400);
  assert.equal((await assign(seeded({ TestCatalog: [] }), "100002")).status, 503);
});

test("history needs the number and phone of the same person, and covers every number of theirs", async () => {
  const env = seeded();
  await submit(env, "100001", "test-3", "2026-11-01T08:00:00Z");
  await submit(env, "100002", "test-7", "2026-12-01T08:00:00Z");
  const bad = await call(env, "GET", "/api/history?cn=100002&phone=909999999");
  assert.equal(bad.status, 404);
  const r = await call(env, "GET", "/api/history?cn=100002&phone=" + encodeURIComponent("+998 90 123-45-67"));
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.results.map((x) => x.testId), ["test-3", "test-7"]);
  assert.equal(r.json.results[0].test, "Test 3");
  assert.equal(r.json.stats.tests, 2);
  assert.equal(r.json.stats.Listening.average, 6.5);
  assert.equal(r.json.testsLeft, 10);
  assert.ok(!JSON.stringify(r.json).includes("901234567"), "phone must not be echoed");
});

test("history survives the Results list being emptied", async () => {
  const env = seeded();
  await submit(env, "100002", "test-2", "2026-12-01T08:00:00Z");
  env.MOCK_DB.store.set("Results", "[]");
  const r = await call(env, "GET", "/api/history?cn=100002&phone=901234567");
  assert.equal(r.json.results.length, 1);
  const a = await assign(env, "100002");
  assert.notEqual(a.json.testId, "test-2");
});

test("organizers see who took which test; the view needs the admin hash", async () => {
  const env = seeded();
  await submit(env, "100001", "test-3", "2026-11-01T08:00:00Z");
  await assign(env, "100002");
  assert.equal((await call(env, "GET", "/api/admin/candidates")).status, 403);
  const r = await call(env, "GET", "/api/admin/candidates", undefined, { "X-Admin-Hash": ADMIN_HASH });
  assert.equal(r.status, 200);
  assert.equal(r.json.people.length, 1);
  const p = r.json.people[0];
  assert.deepEqual(p.numbers.sort(), ["100001", "100002"]);
  assert.equal(p.results[0].testId, "test-3");
  assert.equal(p.pending.length, 1);
  assert.equal(p.testsLeft, 10);
  assert.equal(r.json.tests.find((t) => t.id === "test-3").taken, 1);
});
