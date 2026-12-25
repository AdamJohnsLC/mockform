// The results page: who may see what, and how soon.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile, writeFile, mkdtemp } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { adminCookie } from "./signed-in.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url)), HASH = "a".repeat(64);
const ADMIN_COOKIE = await adminCookie(HASH);
const dir = await mkdtemp(path.join(tmpdir(), "mock-results-"));
await writeFile(path.join(dir, "worker.mjs"), await readFile(path.join(HERE, "..", "worker.js"), "utf8"));
for (const f of ["auth.js", "marking.js", "report.js", "backup.js"]) await writeFile(path.join(dir, f), await readFile(path.join(HERE, "..", f), "utf8"));
const mod = await import(pathToFileURL(path.join(dir, "worker.mjs")).href);
globalThis.fetch = async () => new Response('{"ok":true}', { status: 200, headers: { "Content-Type": "application/json" } });

const ALI = { CandidateNumber: "100001", Name: "Ali Valiyev", Phone: "+998 90 111 11 11", Confirmed: true };
const SIS = { CandidateNumber: "100002", Name: "Guli Valiyeva", Phone: "901111111", Confirmed: true }; // the family phone
const OLIM = { CandidateNumber: "100003", Name: "Olim Karimov", Phone: "902222222", Confirmed: true };
const ATTEMPT = "11111111-2222-4333-8444-555555555555";

function site(seed = {}) {
  const kv = new Map(Object.entries({ TestCatalog: [{ id: "test-1", title: "Test 1" }, { id: "test-2", title: "Test 2" }], Registrations: [ALI, SIS, OLIM], ...seed }).map(([k, v]) => [k, JSON.stringify(v)]));
  const MOCK_DB = {
    async get(k, t) { const r = kv.get(k) ?? null; return r !== null && t === "json" ? JSON.parse(r) : r; },
    async put(k, v) { kv.set(k, String(v)); }, async delete(k) { kv.delete(k); },
    async list({ prefix = "" } = {}) { return { keys: [...kv.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; },
  };
  const m = new Map();
  const storage = {
    async get(k) { return Array.isArray(k) ? new Map(k.filter((x) => m.has(x)).map((x) => [x, m.get(x)])) : structuredClone(m.get(k)); },
    async put(k, v) { if (typeof k === "object") for (const x in k) m.set(x, k[x]); else m.set(k, structuredClone(v)); },
    async delete(k) { for (const x of [].concat(k)) m.delete(x); },
    async list({ prefix = "" } = {}) { return new Map([...m].filter(([k]) => k.startsWith(prefix))); }, async getAlarm() { return null; }, async setAlarm() {},
  };
  const roster = new mod.Roster({ storage, blockConcurrencyWhile: (f) => f() }, { MOCK_DB });
  const env = { ADMIN_PASSWORD_HASH: HASH, GAS_SECRET: "t", __docDelay: 0, MOCK_DB, ROSTER: { idFromName: (n) => n, get: () => ({ fetch: (u, i) => roster.fetch(new Request(u, i)) }) } };
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const call = async (method, p, body, headers = {}) => {
    const res = await mod.default.fetch(new Request("https://app.test" + p, { method, headers: { "Content-Type": "application/json", ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) }), env, ctx);
    return { status: res.status, json: await res.json() };
  };
  return { env, ctx, call, view: (b) => call("POST", "/api/results/view", b), hand: (b) => call("POST", "/api/results/submit", { CandidateNumber: "100001", TestID: "test-1", AttemptID: ATTEMPT, Listening: "6,5", Reading: "-", ListeningRaw: 28, Stage: "listening", ...b }), staff: () => call("GET", "/api/admin/results", null, { Cookie: ADMIN_COOKIE }) };
}

test("a part is on the page as soon as it is handed in", async () => {
  const s = site();
  assert.equal((await s.call("POST", "/api/tests/assign", { candidateNumber: "100001" })).status, 200);
  let r = (await s.view({ cn: "100001", phone: "901111111" })).json;
  assert.equal(r.results.length, 1); assert.equal(r.results[0].state, "taking"); assert.equal(r.results[0].listening, "-");
  const TestID = r.results[0].testId;
  await s.hand({ TestID });
  r = (await s.view({ cn: "100001", phone: "+998 (90) 111-11-11" })).json;
  assert.equal(r.name, "Ali Valiyev"); assert.equal(r.results.length, 1);
  assert.equal(r.results[0].listening, "6,5"); assert.equal(r.results[0].listeningRaw, 28); assert.equal(r.results[0].state, "taking");
  await s.hand({ TestID, Reading: "7", ReadingRaw: 30, Stage: undefined });
  r = (await s.view({ cn: "100001", phone: "901111111" })).json;
  assert.equal(r.results[0].reading, "7,0"); assert.equal(r.results[0].readingRaw, 30); assert.equal(r.results[0].state, "in");
  assert.ok(Math.abs(Date.parse(r.results[0].at) - Date.now()) < 60000);
});

test("the secret id of a test opens that test and nothing else", async () => {
  const s = site({ TestHistory: { "100001|test-2": { CandidateNumber: "100001", TestID: "test-2", Listening: "5,0", Reading: "5,5", Timestamp: "2026-11-01T10:00:00Z" } } });
  await s.hand({});
  const r = (await s.view({ attempt: ATTEMPT })).json;
  assert.deepEqual(r.results.map((x) => x.testId), ["test-1"]);
  assert.ok(!JSON.stringify(r).includes(ATTEMPT)); assert.ok(!/90\s?111/.test(JSON.stringify(r)));
  assert.equal((await s.view({ attempt: "11111111-2222-4333-8444-000000000000" })).status, 404);
  assert.equal((await s.view({ attempt: "" })).status, 400);
  assert.equal((await s.view({ cn: "100001", phone: "901111111" })).json.results.length, 2);
});

test("the wrong phone shows nothing, and guessing is stopped", async () => {
  const s = site();
  await s.hand({});
  const a = await s.view({ cn: "100001", phone: "902222222" }), b = await s.view({ cn: "999999", phone: "902222222" });
  assert.equal(a.status, 404); assert.deepEqual(a.json, b.json, "an unknown number looks the same as a wrong phone");
  for (let i = 0; i < 8; i++) await s.view({ cn: "100001", phone: "9000000" + String(10 + i) });
  assert.equal((await s.view({ cn: "100001", phone: "901111111" })).status, 429);
  assert.equal((await s.view({ cn: "100003", phone: "902222222" })).status, 200, "other candidates are not stopped");
});

test("people who share a phone do not see each other's results", async () => {
  const s = site();
  await s.hand({}); await s.hand({ CandidateNumber: "100002", AttemptID: ATTEMPT.replace("1111", "2222") });
  assert.deepEqual((await s.view({ cn: "100001", phone: "901111111" })).json.results.map((x) => x.cn), ["100001"]);
});

test("the staff see everybody, without phone numbers; nobody else does", async () => {
  const s = site();
  await s.hand({}); await s.hand({ CandidateNumber: "100003", AttemptID: ATTEMPT.replace("1111", "3333"), Stage: undefined, Reading: "8" });
  assert.equal((await s.call("GET", "/api/admin/results")).status, 403);
  const r = (await s.staff()).json;
  assert.deepEqual(r.results.map((x) => x.name).sort(), ["Ali Valiyev", "Olim Karimov"]);
  assert.ok(!/901111111|902222222|Phone/.test(JSON.stringify(r)));
});

test("the Google Sheet gets each candidate's phone; the lists kept here never do", async () => {
  const was = globalThis.fetch, sent = [], later = [];
  const sheet = [
    { CandidateNumber: "100001", TestID: "test-1", Listening: "6,5", Reading: "7,0", Writing: "6,0" }, // from before the column
    { CandidateNumber: "100003", TestID: "test-1", Listening: "5,0", Reading: "5,0", Phone: "+998 90 222 22 22" },
    { CandidateNumber: "999999", TestID: "test-1", Listening: "5,0", Reading: "5,0" }, // nobody knows this one's phone
  ];
  globalThis.fetch = async (u, i) => {
    const b = JSON.parse((i && i.body) || "{}");
    sent.push(b);
    return new Response(JSON.stringify(b.method === "GET" && b.sheet === "Results" ? sheet : { ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const s = site();
    s.env.GAS_URL = "https://script.google.com/macros/s/x/exec";
    s.ctx.waitUntil = (p) => later.push(p);
    const res = await s.call("GET", "/api?sheet=Results", null, { Cookie: ADMIN_COOKIE });
    await Promise.all(later);
    assert.equal(res.status, 200);
    assert.ok(!/90 ?222|90 ?111/.test(JSON.stringify(res.json)), "no phone in the answer");
    assert.ok(!/90 ?222|90 ?111/.test(String(await s.env.MOCK_DB.get("Results"))), "no phone in the stored list");
    const fills = sent.filter((b) => b.method === "UPSERT" && b.sheet === "Results");
    assert.equal(fills.length, 1, "only the row that lacks a phone we know");
    const body = fills[0].body && fills[0].body.data ? fills[0].body : fills[0];
    assert.deepEqual(Object.keys(body.data).sort(), ["CandidateNumber", "Phone", "TestID"], "marks are not touched");
    assert.match(body.data.Phone, /90 111 11 11/);
    sent.length = 0;
    await s.hand({ Reading: "7", ReadingRaw: 30, Stage: undefined });
    await Promise.all(later);
    const up = sent.filter((b) => b.method === "UPSERT" && b.sheet === "Results").pop();
    assert.ok(up, "a finished test goes to the sheet");
    assert.match((up.body && up.body.data ? up.body : up).data.Phone, /90 111 11 11/);
  } finally { globalThis.fetch = was; }
});
