// Marking on the server, the admin sign-in, and the dated copies.
// Run with: node --test tests/*.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFile, writeFile, mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url)), dir = await mkdtemp(path.join(os.tmpdir(), "mock-safety-"));
await writeFile(path.join(dir, "worker.mjs"), await readFile(path.join(HERE, "..", "worker.js"), "utf8"));
for (const f of ["auth.js", "marking.js", "report.js", "backup.js"]) await writeFile(path.join(dir, f), await readFile(path.join(HERE, "..", f), "utf8"));
const mod = await import(pathToFileURL(path.join(dir, "worker.mjs")).href);

const PASSWORD = "unit-test-placeholder", HASH = createHash("sha256").update(PASSWORD).digest("hex");
const KEY = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [i + 1, "word" + (i + 1)]));
Object.assign(KEY, { 7: "8.30", 21: "B/D", 22: "B/D" });
const TESTKEY = { testId: "test-1", contentHashes: { listening: "aaaaaaaaaaaaaaaa", reading: "bbbbbbbbbbbbbbbb" }, listening: KEY, reading: { ...KEY, 3: "TRUE" }, hints: { listening: { multi: [["21", "22"]], time: { 7: { p: "a" } } } } };
const ALI = { CandidateNumber: "100001", Name: "Ali Valiyev", Phone: "901111111" }, A = "11111111-2222-4333-8444-555555555555";

function site(seed = {}) {
  const kv = new Map(Object.entries({ TestCatalog: [{ id: "test-1", title: "Test 1" }], Registrations: [ALI], "testkey:test-1": TESTKEY, ...seed }).map(([k, v]) => [k, { v: JSON.stringify(v) }]));
  const MOCK_DB = {
    async get(k, t) { const r = kv.get(k); if (!r) return null; return t === "json" ? JSON.parse(r.v) : t === "arrayBuffer" ? r.v.buffer.slice(r.v.byteOffset, r.v.byteOffset + r.v.byteLength) : r.v; },
    async put(k, v, o) { kv.set(k, { v: v instanceof Uint8Array ? v : String(v), metadata: o && o.metadata, ttl: o && o.expirationTtl }); }, async delete(k) { kv.delete(k); },
    async list({ prefix = "" } = {}) { return { keys: [...kv].filter(([k]) => k.startsWith(prefix)).map(([name, x]) => ({ name, metadata: x.metadata })), list_complete: true }; },
  };
  const m = new Map(), storage = {
    async get(k) { return Array.isArray(k) ? new Map(k.filter((x) => m.has(x)).map((x) => [x, m.get(x)])) : structuredClone(m.get(k)); },
    async put(k, v) { if (typeof k === "object") for (const x in k) m.set(x, k[x]); else m.set(k, structuredClone(v)); },
    async delete(k) { for (const x of [].concat(k)) m.delete(x); },
    async list({ prefix = "" } = {}) { return new Map([...m].filter(([k]) => k.startsWith(prefix))); }, async getAlarm() { return null; }, async setAlarm() {},
  };
  let line = Promise.resolve();
  const roster = new mod.Roster({ storage, blockConcurrencyWhile: (f) => (line = line.then(f)) }, { MOCK_DB });
  const db = new DatabaseSync(":memory:");
  const sql = { exec(q, ...a) { const st = db.prepare(q), rows = /^\s*SELECT/i.test(q) ? st.all(...a) : (st.run(...a), []); return { toArray: () => rows.map((r) => ({ ...r })) }; } };
  const accounts = new mod.Accounts({ storage: { sql, transactionSync(f) { db.exec("BEGIN"); try { f(); db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); throw e; } } } });
  const bind = (o) => ({ idFromName: (n) => n, get: () => ({ fetch: (u, i) => o.fetch(new Request(u, i)) }) });
  const env = { ADMIN_PASSWORD_HASH: HASH, GAS_SECRET: "t", __docDelay: 0, MOCK_DB, ROSTER: bind(roster), ACCOUNTS: bind(accounts) };
  const drive = [];
  globalThis.fetch = async (u, o) => { const b = JSON.parse(o.body); if (b.html) drive.push(b); return new Response(JSON.stringify({ ok: true })); };
  const call = async (method, p, body, headers = {}) => {
    const res = await mod.default.fetch(new Request("https://app.test" + p, { method, headers: { "Content-Type": "application/json", ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) }), env, { waitUntil() {}, passThroughOnException() {} });
    return { status: res.status, json: await res.json().catch(() => null), cookie: res.headers.get("Set-Cookie") || "", text: "" };
  };
  const login = (password, ip = "10.0.0.1") => call("POST", "/api/admin/login", { password }, { "CF-Connecting-IP": ip });
  const hand = (b) => call("POST", "/api/results/submit", { CandidateNumber: "100001", TestID: "test-1", AttemptID: A, ...b });
  return { env, kv, sql, drive, call, login, hand, results: async () => JSON.parse(await env.ROSTER.get("main").fetch("https://r/", { method: "POST", body: JSON.stringify({ op: "get", key: "Results" }) }).then((r) => r.json()).then((r) => r.value)) };
}
const said = (n, more = {}) => ({ answers: { ...Object.fromEntries(Object.entries(KEY).slice(0, n)), ...more }, types: { 1: "gap-fill", 2: "gap-fill" }, hash: "aaaaaaaaaaaaaaaa" });

test("the server marks the answers; a score the page claims is ignored", async () => {
  const s = site(), r = await s.hand({ Stage: "listening", Listening: "9", ListeningRaw: 40, Answers: { listening: said(5, { 2: "wrong" }) } });
  assert.equal(r.status, 200); assert.ok(!JSON.stringify(r.json).includes("word"));
  const row = (await s.results())[0];
  assert.equal(row.Listening, "2,5"); assert.equal(row.Verified, "Yes");
  assert.deepEqual(JSON.parse(s.sql.exec("SELECT * FROM answers").toArray()[0].marks), [[1, "gap-fill", 1], [2, "gap-fill", 0]]);
});

test("choose TWO in any order, and a time beside a.m.", async () => {
  const marks = async (answers) => { const t = site(); await t.hand({ Answers: { listening: { answers, types: Object.fromEntries(Object.keys(answers).map((q) => [q, "mcq"])), hash: "" } } }); return JSON.parse(t.sql.exec("SELECT * FROM answers").toArray()[0].marks).map((x) => x[2]); };
  assert.deepEqual(await marks({ 21: "D", 22: "B" }), [1, 1]);
  assert.deepEqual(await marks({ 21: "D", 22: "A" }), [1, 0]);
  assert.deepEqual(await marks({ 7: "8:30" }), [1]);
  assert.deepEqual(await marks({ 7: "20:30" }), [0]);
});

test("what was handed in first counts", async () => {
  const s = site();
  await s.hand({ Stage: "listening", Answers: { listening: said(4) } });
  await s.hand({ Answers: { listening: said(40), reading: { answers: { 3: "true" }, types: {}, hash: "bbbbbbbbbbbbbbbb" } } });
  const row = (await s.results())[0];
  assert.equal(row.Listening, "2,5"); assert.equal(row.Reading, "1");
});

test("trying the same test over and over is stopped", async () => {
  const s = site(), codes = [];
  for (let i = 0; i < 12; i++) codes.push((await s.hand({ AttemptID: "attempt-number-" + (10 + i), Answers: { listening: said(1) } })).status);
  assert.deepEqual(codes, [...Array(10).fill(200), 429, 429]);
});

test("without a key nothing is lost: the page is told to try later", async () => {
  const s = site({ "testkey:test-1": {} });
  assert.equal((await s.hand({ Answers: { listening: said(5) } })).status, 503);
});

test("a ready-made score for one of our tests is kept but flagged", async () => {
  const s = site();
  await s.hand({ Listening: "9", ListeningRaw: 40, Reading: "9" });
  assert.match((await s.results())[0].Verified, /not marked by this site/);
});

test("the answer key is not handed out any more", async () => {
  const s = site(); s.env.__keysClose = 1;
  const r = await s.call("POST", "/api/tests/key", { testId: "test-1", module: "listening" });
  assert.equal(r.status, 410); assert.ok(!JSON.stringify(r.json).includes("word"));
});

test("the teacher's report is made here, with the right answers, and the page only hears it was kept", async () => {
  const s = site(), r = await s.call("POST", "/api/results/report", { CandidateNumber: "100001", TestID: "test-1", AttemptID: A, First: "Ali", Last: "<b>V", Timestamp: "24/12/2026", Answers: { listening: said(5, { 6: "<script>" }) }, Writing: { task1: "One two three", task2: "Four" } });
  assert.deepEqual(r.json, { ok: true });
  const f = s.drive[0];
  assert.match(f.filename, /^IELTS_100001_Ali__b_V_L5_R0_.*\.html$/); assert.equal(f.attemptId, A);
  assert.ok(f.html.includes("word40") && f.html.includes("One two three") && f.html.includes("5 of 40 right"));
  assert.ok(!f.html.includes("<script>") && !f.html.includes("<b>V")); assert.ok(f.html.includes("&lt;script&gt;"));
  assert.equal((f.html.match(/<script/g) || []).length, 1, "only its own script"); assert.match(f.html, /default-src 'none'/);
  assert.ok(!/(src|href)="https?:/.test(f.html), "nothing is loaded from outside");
});

const PAPER = { CandidateNumber: "100001", TestID: "test-1", AttemptID: A, First: "Ali", Last: "Valiyev", Answers: { listening: said(5) }, Writing: { task1: "One two three", task1Question: "What does the chart show?", task2: "Four", task2Question: "Do you agree?", submittedAt: new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate(), 6, 5)).toISOString() } };
const papers = (s, op, value) => s.env.ROSTER.get().fetch("https://p/", { method: "POST", body: JSON.stringify({ op, value }) }).then((r) => r.json()).then((r) => r.value);

test("a hand-in is kept here: the test computer does not wait for Drive, and Drive gets its copy later", async () => {
  const s = site(), real = globalThis.fetch; let down = true, asked = 0;
  globalThis.fetch = async (u, o) => { if (JSON.parse(o.body).html) asked++; return down ? new Response("busy", { status: 500 }) : real(u, o); };
  const r = await s.call("POST", "/api/results/report", PAPER); assert.deepEqual(r.json, { ok: true });
  await new Promise((f) => setTimeout(f, 20)); assert.equal(asked, 1); assert.equal(s.drive.length, 0);
  assert.equal((await papers(s, "paperWaiting")).length, 1, "it still has to go to Drive");
  assert.equal((await papers(s, "paperList", ["100001"])).length, 1); assert.equal((await papers(s, "paperList", ["10000"])).length, 0);
  // the hour comes, and Drive answers again
  down = false; const now = Date.now; Date.now = () => now() + 5 * 60000; let jobs = [];
  try { await mod.default.scheduled({}, s.env, { waitUntil: (p) => jobs.push(p) }); await Promise.all(jobs); } finally { Date.now = now; }
  assert.equal(s.drive.length, 1); assert.equal(s.drive[0].attemptId, A); assert.match(s.drive[0].html, /What does the chart show\?/); assert.match(s.drive[0].html, /, 11:05</, "Tashkent time");
  assert.equal((await papers(s, "paperWaiting")).length, 0);
  await s.call("POST", "/api/results/report", PAPER); assert.equal((await papers(s, "paperList", ["100001"])).length, 1, "sent twice, kept once");
});

test("without the store the file goes to Drive as before", async () => {
  const s = site(); delete s.env.ROSTER;
  assert.equal((await s.call("POST", "/api/results/report", PAPER)).status, 200); assert.equal(s.drive.length, 1);
  globalThis.fetch = async () => new Response("busy", { status: 500 });
  assert.equal((await s.call("POST", "/api/results/report", PAPER)).status, 502);
});

test("signing in: the password works, its hash doesn't, and the cookie can't be made up", async () => {
  const s = site(), ok = await s.login(PASSWORD), cookie = ok.cookie.split(";")[0];
  assert.equal(ok.status, 200); assert.match(ok.cookie, /HttpOnly; Secure; SameSite=Strict/);
  const stats = (h) => s.call("GET", "/api/admin/backups", undefined, h).then((r) => r.status);
  assert.equal(await stats({ Cookie: cookie }), 200);
  assert.equal(await stats({}), 403);
  assert.equal(await stats({ "X-Admin-Hash": HASH }), 403);
  assert.equal(await stats({ Cookie: cookie.slice(0, -4) + "AAA=" }), 403);
  assert.equal(await stats({ Cookie: cookie.replace(/=\d{13}/, "=" + (Date.now() + 9e9)) }), 403);
  assert.equal(await stats({ Cookie: cookie, Origin: "https://elsewhere.example" }), 403);
  assert.equal((await s.login(HASH)).status, 401);
  s.env.ADMIN_PASSWORD_HASH = "c".repeat(64);
  assert.equal(await stats({ Cookie: cookie }), 403, "a new password signs everybody out");
});

test("guessing is stopped after five, also all at once, and only for that address", async () => {
  const s = site(), codes = (await Promise.all(Array.from({ length: 12 }, () => s.login("nope")))).map((r) => r.status);
  assert.equal(codes.filter((c) => c === 401).length, 5); assert.equal(codes.filter((c) => c === 429).length, 7);
  assert.equal((await s.login(PASSWORD)).status, 429);
  assert.equal((await s.login(PASSWORD, "10.0.0.2")).status, 200);
});

test("one copy a day; putting it back undoes a deletion and can itself be undone", async () => {
  const s = site({ Settings: { registration_mode: "cdi" } }), cookie = (await s.login(PASSWORD)).cookie.split(";")[0], admin = (m, p, b) => s.call(m, "/api/admin/" + p, b, { Cookie: cookie });
  await s.hand({ Answers: { listening: said(5) } });
  s.sql.exec("INSERT INTO users VALUES (7, 'Ali', '', 1, 1)");
  const night = async () => { const jobs = []; await mod.default.scheduled({}, s.env, { waitUntil: (p) => jobs.push(p) }); await Promise.all(jobs); };
  await night(); await night();
  let list = (await admin("GET", "backups")).json.backups;
  assert.equal(list.length, 1); assert.equal(list[0].registrations, 1); assert.equal(list[0].results, 1); assert.equal(list[0].accounts, 1);
  assert.equal(s.kv.get("backup:" + list[0].name).ttl, 35 * 86400);
  const ask = (op, key, value) => s.env.ROSTER.get().fetch("https://r/", { method: "POST", body: JSON.stringify({ op, key, value }) }).then((r) => r.json()).then((r) => r.value);
  await ask("put", "Registrations", "[]"); s.sql.exec("DELETE FROM users"); s.sql.exec("DELETE FROM answers");
  const r = await admin("POST", "backups/restore", { name: list[0].name, parts: ["registrations", "accounts"] });
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(await ask("get", "Registrations"))[0].Name, "Ali Valiyev");
  assert.equal(s.sql.exec("SELECT * FROM users").toArray().length, 1); assert.equal(s.sql.exec("SELECT * FROM answers").toArray().length, 1);
  await admin("POST", "backups/restore", { name: r.json.before, parts: ["registrations"] });
  assert.equal(await ask("get", "Registrations"), "[]");
  assert.equal((await admin("POST", "backups/restore", { name: "2020-01-01", parts: ["registrations"] })).status, 404);
  assert.equal((await admin("POST", "backups/restore", { name: list[0].name, parts: ["constructor"] })).status, 400);
});
