// Seats must be right wherever the request lands. Cloudflare KV shows a write at once
// in the location that made it and up to a minute later everywhere else, so a phone
// (the bot) and a PC (the website) can read different rosters. These tests give the
// real worker.js a KV with that delay.  Run with:  node --test tests/*.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHmac } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { adminCookie } from "./signed-in.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOKEN = "unit-test-placeholder", ADMIN_HASH = "a".repeat(64);
const ADMIN_COOKIE = await adminCookie(ADMIN_HASH);
const dir = await mkdtemp(path.join(tmpdir(), "mock-slots-"));
await writeFile(path.join(dir, "worker.mjs"), await readFile(path.join(HERE, "..", "worker.js"), "utf8"));
for (const f of ["auth.js", "marking.js", "report.js", "backup.js"]) await writeFile(path.join(dir, f), await readFile(path.join(HERE, "..", f), "utf8"));
const mod = await import(pathToFileURL(path.join(dir, "worker.mjs")).href);
const worker = mod.default;
globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200, headers: { "Content-Type": "application/json" } });

const SESSIONS = [{ id: "main_0900", label: "09:00", mainSeats: 10, teachers: 2, speakingEnabled: true, speakingDuration: 15, mainDuration: 150, bufferMinutes: 10 }];
const settings = { registration_mode: "cdi", session_config: JSON.stringify(SESSIONS), test_date: new Date(Date.now() + 5 * 864e5).toISOString() };

// One database, two locations ("phone", "pc"), each with its own cached copy.
function world(seed = {}) {
  const central = new Map(Object.entries({ Settings: settings, ...seed }).map(([k, v]) => [k, JSON.stringify(v)]));
  const objects = new Map();
  const make = (name) => {
    const cache = new Map(), pending = [];
    const kv = {
      async get(k, type) {
        if (!cache.has(k)) cache.set(k, central.get(k) ?? null);
        const raw = cache.get(k);
        return raw == null ? null : type === "json" ? JSON.parse(raw) : raw;
      },
      async put(k, v) { cache.set(k, String(v)); central.set(k, String(v)); },
      async delete(k) { cache.set(k, null); central.delete(k); },
      async list({ prefix = "" } = {}) { return { keys: [...central.keys()].filter((k) => k.startsWith(prefix)).map((n) => ({ name: n })), list_complete: true }; },
    };
    const env = { BOT_TOKEN: TOKEN, ADMIN_PASSWORD_HASH: ADMIN_HASH, GAS_SECRET: "t", __docDelay: 0, MOCK_DB: kv };
    if (mod.Roster) env.ROSTER = namespace(objects, kv);
    const ctx = { waitUntil(p) { pending.push(Promise.resolve(p).catch(() => {})); }, passThroughOnException() {} };
    return {
      name, env, expire: () => cache.clear(),
      async call(method, p, body, headers = {}) {
        const init = { method, headers: { "Content-Type": "application/json", ...headers } };
        if (body !== undefined) init.body = JSON.stringify(body);
        const res = await worker.fetch(new Request("https://app.test" + p, init), env, ctx);
        return { status: res.status, json: await res.json().catch(() => null) };
      },
    };
  };
  return { phone: make("phone"), pc: make("pc"), central };
}
// The part of a Durable Object namespace the worker uses.
function namespace(objects, kv) {
  return {
    idFromName: (n) => n,
    get: (id) => {
      if (!objects.has(id)) {
        const m = new Map();
        let line = Promise.resolve(); // one event at a time, as Cloudflare does
        const storage = {
          async get(k) { return Array.isArray(k) ? new Map(k.filter((x) => m.has(x)).map((x) => [x, m.get(x)])) : m.get(k); },
          async put(k, v) { if (typeof k === "object") for (const x in k) m.set(x, k[x]); else m.set(k, v); },
          async delete(k) { for (const x of [].concat(k)) m.delete(x); },
          async list({ prefix = "" } = {}) { return new Map([...m].filter(([k]) => k.startsWith(prefix))); },
          async getAlarm() { return null; }, async setAlarm() {},
        };
        objects.set(id, new mod.Roster({ storage, blockConcurrencyWhile: (f) => (line = line.then(f)) }, { MOCK_DB: kv }));
      }
      return { fetch: (u, i) => objects.get(id).fetch(new Request(u, i)) };
    },
  };
}

function launch(id) {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), query_id: "x", user: JSON.stringify({ id, first_name: "Ali", last_name: "V" }) });
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => k + "=" + v).join("\n");
  p.set("hash", createHmac("sha256", createHmac("sha256", "WebAppData").update(TOKEN).digest()).update(check).digest("hex"));
  return p.toString();
}
const mini = (at, id, p, body = {}) => at.call("POST", "/api/tg/" + p, body, { "X-Telegram-Init-Data": launch(id) });
const book = (at, id, name, phone, speak = "12:00") => mini(at, id, "register", { name, phone, school: "other", sessionId: "main_0900", speak });
const seats = async (at) => Object.fromEntries((await at.call("GET", "/api/?sheet=Seats")).json.map((r) => [r.Slot, r.Remaining]));
const roster = async (at) => (await at.call("GET", "/api/?sheet=Registrations", undefined, { Cookie: ADMIN_COOKIE })).json;

test("a booking in the bot lowers the seats on the website straight away", async () => {
  const w = world();
  assert.equal((await seats(w.pc)).main_0900, 10); // the website has been open: its copy is cached
  assert.equal((await book(w.phone, 1, "Ali Valiyev", "901234567")).status, 200);
  const s = await seats(w.pc);
  assert.equal(s.main_0900, 9);
  assert.equal(s.speak_1200, 1);
});

test("a booking on one side never wipes a booking made on the other", async () => {
  const w = world();
  await seats(w.pc); await seats(w.phone);
  await book(w.phone, 1, "Ali Valiyev", "901234567");
  await book(w.pc, 2, "Vali Aliyev", "907654321", "12:15");
  w.pc.expire(); w.phone.expire();
  assert.deepEqual((await roster(w.pc)).map((r) => r.Name).sort(), ["Ali Valiyev", "Vali Aliyev"]);
  assert.equal((await seats(w.phone)).main_0900, 8);
});

test("the third person can't take a speaking time with two examiners", async () => {
  const w = world();
  await seats(w.pc); await seats(w.phone);
  assert.equal((await book(w.phone, 1, "Ali Valiyev", "901234567")).status, 200);
  assert.equal((await book(w.pc, 2, "Vali Aliyev", "907654321")).status, 200);
  const third = await book(w.phone, 3, "Soli Karimov", "909999999");
  assert.equal(third.json.error, "SPEAKING_SLOT_FULL");
});

test("many bookings at the same moment: nobody is lost, nobody is over the limit", async () => {
  const w = world();
  const times = ["11:45", "12:00", "12:15", "12:30"];
  const all = await Promise.all(Array.from({ length: 12 }, (_, i) => book(i % 2 ? w.pc : w.phone, 100 + i, "Person " + "ABCDEFGHIJKL"[i], "9012345" + (10 + i), times[i % 4])));
  const ok = all.filter((r) => r.status === 200).length, rows = await roster(w.pc), s = await seats(w.phone);
  assert.equal(rows.length, ok);
  for (const t of times) assert.ok(rows.filter((r) => r.SpeakingTime.startsWith(t)).length <= 2, t);
  assert.equal(s.main_0900, 10 - rows.length);
});

test("cancelling gives the seat back everywhere", async () => {
  const w = world();
  const r = await book(w.phone, 1, "Ali Valiyev", "901234567");
  assert.equal((await seats(w.pc)).main_0900, 9);
  await mini(w.phone, 1, "cancel", { cn: r.json.cn });
  assert.equal((await seats(w.pc)).main_0900, 10);
});

test("the store takes over the bookings KV already has", async () => {
  const w = world({ Registrations: [{ CandidateNumber: "111111", Name: "Old", Phone: "998901111111", Session: "09:00 (est.)", SpeakingTime: "12:00 (est.)", Confirmed: true }] });
  assert.equal((await seats(w.pc)).main_0900, 9);
  await book(w.phone, 1, "Ali Valiyev", "901234567");
  assert.equal((await roster(w.pc)).length, 2);
});

// ---- results, one part at a time ----
const submit = (at, body) => at.call("POST", "/api/results/submit", { CandidateNumber: "111111", TestID: "test-1", AttemptID: "attempt-0001", ...body });
const seed = () => ({ Registrations: [{ CandidateNumber: "111111", Name: "Ali Valiyev", Phone: "998901111111", Session: "09:00 (est.)", Confirmed: true }], TestCatalog: [{ id: "test-1", title: "Test 1" }, { id: "test-2", title: "Test 2" }] });
const adminGet = (at, p) => at.call("GET", p, undefined, { Cookie: ADMIN_COOKIE });

test("listening and reading show up as soon as each is handed in, anywhere", async () => {
  const w = world(seed());
  assert.deepEqual((await adminGet(w.phone, "/api/admin/live")).json.live, []);
  await submit(w.pc, { Listening: "6,5", ListeningRaw: 28, Reading: "-", Stage: "listening" });
  let [e] = (await adminGet(w.phone, "/api/admin/live")).json.live;
  assert.deepEqual([e.Name, e.Listening, e.ListeningRaw, e.Reading, !!e.stages.done, e.test], ["Ali Valiyev", "6,5", 28, "-", false, "Test 1"]);
  await submit(w.pc, { Listening: "6,5", Reading: "7,0", ReadingRaw: 30, Stage: "reading" });
  await submit(w.pc, { Listening: "6,5", Reading: "7,0" });
  [e] = (await adminGet(w.phone, "/api/admin/live")).json.live;
  assert.deepEqual([e.Reading, e.ReadingRaw, e.ListeningRaw, Object.keys(e.stages).sort().join()], ["7,0", 30, 28, "done,listening,reading"]);
});

test("a late part never hides a score that is already in", async () => {
  const w = world(seed());
  await submit(w.pc, { Listening: "6,5", Reading: "7,0" });
  await submit(w.pc, { Listening: "6,5", Reading: "-", Stage: "listening" });
  const [e] = (await adminGet(w.pc, "/api/admin/live")).json.live;
  assert.equal(e.Reading, "7,0");
});

test("the same test stays assigned between the parts, a new one comes after the end", async () => {
  const w = world(seed());
  const ask = async (at) => (await at.call("POST", "/api/tests/assign", { candidateNumber: "111111" })).json;
  const first = await ask(w.pc);
  assert.equal(first.name, "Ali Valiyev");
  await submit(w.pc, { TestID: first.testId, Listening: "6,5", Reading: "-", Stage: "listening" });
  assert.equal((await ask(w.phone)).testId, first.testId);
  await submit(w.pc, { TestID: first.testId, Listening: "6,5", Reading: "7,0", Stage: "reading" });
  assert.equal((await ask(w.phone)).testId, first.testId);
  await submit(w.pc, { TestID: first.testId, Listening: "6,5", Reading: "7,0" });
  assert.notEqual((await ask(w.phone)).testId, first.testId);
});

test("a full room handing in at once: every result is kept", async () => {
  const w = world(seed());
  await Promise.all(Array.from({ length: 20 }, (_, i) => submit(i % 2 ? w.pc : w.phone, { CandidateNumber: String(200000 + i), AttemptID: "attempt-" + (1000 + i), Listening: "6,0", Reading: "-", Stage: "listening" })));
  assert.equal((await adminGet(w.pc, "/api/admin/live")).json.live.length, 20);
});

test("the backup copy never misses a change made while it is being written", async () => {
  const m = new Map(), kv = new Map();
  let during = null, fail = false;
  const storage = {
    async get(k) { return Array.isArray(k) ? new Map(k.filter((x) => m.has(x)).map((x) => [x, m.get(x)])) : m.get(k); },
    async put(k, v) { if (typeof k === "object") for (const x in k) m.set(x, k[x]); else m.set(k, v); },
    async delete(k) { for (const x of [].concat(k)) m.delete(x); },
    async list({ prefix = "" } = {}) { return new Map([...m].filter(([k]) => k.startsWith(prefix))); },
    async getAlarm() { return null; }, async setAlarm() {},
  };
  const MOCK_DB = {
    async get(k) { return kv.get(k) ?? null; },
    async put(k, v) { if (fail) throw new Error("busy"); kv.set(k, v); if (during) { const f = during; during = null; await f(); } },
  };
  const r = new mod.Roster({ storage, blockConcurrencyWhile: (f) => f() }, { MOCK_DB });
  const save = (v) => r.fetch(new Request("https://roster/", { method: "POST", body: JSON.stringify({ op: "put", key: "LiveResults", value: v }) }));
  await save('{"a":1}');
  during = () => save('{"a":2}');
  await r.alarm(); await r.alarm();
  assert.equal(kv.get("LiveResults"), '{"a":2}');
  await save('{"a":3}'); fail = true;
  await assert.rejects(() => r.alarm());
  fail = false; await r.alarm();
  assert.equal(kv.get("LiveResults"), '{"a":3}', "a failed copy is made again");
});

// ---------------------------------------------------------------- changing a seat
const TWO = [
  { id: "main_0900", label: "09:00", mainSeats: 1, teachers: 2, speakingEnabled: true, speakingDuration: 15, mainDuration: 150, bufferMinutes: 10 },
  { id: "main_1300", label: "13:00", mainSeats: 10, teachers: 2, speakingEnabled: true, speakingDuration: 15, mainDuration: 150, bufferMinutes: 10 },
];
const seat = (cn, name, phone, session, speak, more = {}) => ({ CandidateNumber: cn, Name: name, Phone: "998" + phone, School: "Other", Session: session + " (est.)", MainTime: session + " (est.)", SpeakingTime: speak + " (est.)", speakingtime: speak + " (est.)", Confirmed: true, Timestamp: "2026-01-01T00:00:00.000Z", LinkToken: "k" + "a".repeat(14) + cn, ...more });
const two = (rows, more = {}) => world({ Settings: { ...settings, session_config: JSON.stringify(TWO), ...more }, Registrations: rows });
const patch = (at, phone, name, data, headers = {}) => at.call("PATCH", "/api/Phone/998" + phone + "?sheet=Registrations", { data }, { "X-Candidate-Name": name, ...headers });
const move = { Session: "09:00 (est.)", MainTime: "09:00 (est.)", SpeakingTime: "12:00 (est.)", ExamType: "Main" };
const web = (at, name, phone, session, speak) => at.call("POST", "/api/?sheet=Registrations", { data: { Name: name, Phone: "998" + phone, School: "Other", Session: session + " (est.)", MainTime: session + " (est.)", SpeakingTime: speak + " (est.)", Timestamp: new Date().toISOString() } }, { Cookie: ADMIN_COOKIE }); // the staff at the desk
const at = (rows, cn) => rows.find((r) => r.CandidateNumber === cn);

test("a seat can't be moved into a full session", async () => {
  const w = two([seat("111111", "Ali A", "901111111", "09:00", "12:15"), seat("222222", "Bek B", "902222222", "13:00", "10:00")]);
  const r = await patch(w.pc, "902222222", "Bek B", move);
  assert.equal(r.status, 409); assert.equal(r.json.error, "SESSION_FULL");
  assert.equal(at(await roster(w.pc), "222222").Session, "13:00 (est.)");
});

test("after the deadline a seat can't be moved", async () => {
  const w = two([seat("222222", "Bek B", "902222222", "13:00", "10:00")], { deadline: new Date(Date.now() - 36e5).toISOString() });
  assert.equal((await patch(w.pc, "902222222", "Bek B", move)).status, 403);
  assert.equal((await w.pc.call("POST", "/api/change-speaking-slot", { CandidateNumber: "222222", Phone: "902222222", NewSpeakingTime: "10:15" })).status, 403);
  assert.equal(at(await roster(w.pc), "222222").SpeakingTime, "10:00 (est.)");
});

test("the last seat of a session goes to one person, new or moving", async () => {
  const people = Array.from({ length: 5 }, (_, i) => seat("30000" + i, "Move " + "ABCDE"[i], "90300000" + i, "13:00", ["10:00", "10:15", "10:30", "10:45", "11:00"][i]));
  const w = two(people);
  await Promise.all([
    ...people.map((p, i) => patch(i % 2 ? w.pc : w.phone, p.Phone.slice(3), p.Name, { ...move, SpeakingTime: ["12:00", "12:15", "12:30", "12:45", "13:00"][i] + " (est.)" })),
    ...[0, 1, 2].map((i) => web(w.pc, "New " + "ABC"[i], "90400000" + i, "09:00", ["13:15", "13:30", "13:45"][i])),
  ]);
  const rows = await roster(w.pc);
  assert.equal(rows.filter((r) => /^09:00/.test(r.Session)).length, 1);
  assert.equal(rows.filter((r) => /^Move/.test(r.Name)).length, 5, "nobody who had a seat lost it");
});

test("one speaking time left: only one of those moving gets it", async () => {
  const people = Array.from({ length: 5 }, (_, i) => seat("50000" + i, "Talk " + "ABCDE"[i], "90500000" + i, "13:00", ["10:00", "10:15", "10:30", "10:45", "11:00"][i]));
  const w = two(people);
  const got = await Promise.all(people.map((p, i) => (i % 2 ? w.pc : w.phone).call("POST", "/api/change-speaking-slot", { CandidateNumber: p.CandidateNumber, Phone: p.Phone, NewSpeakingTime: "09:00" })));
  assert.equal(got.filter((r) => r.status === 200).length, 2);
  assert.equal((await roster(w.pc)).filter((r) => r.SpeakingTime === "09:00 (est.)").length, 2);
});

test("speaking can't be moved into the candidate's own test", async () => {
  const w = two([seat("222222", "Bek B", "902222222", "13:00", "10:00")]);
  assert.equal((await w.pc.call("POST", "/api/change-speaking-slot", { CandidateNumber: "222222", Phone: "902222222", NewSpeakingTime: "14:00" })).status, 409);
});

test("a candidate changes the time and nothing else", async () => {
  const w = two([seat("222222", "Bek B", "902222222", "13:00", "10:00")]);
  const r = await patch(w.pc, "902222222", "Old Name", { ...move, SpeakingTime: "12:00 (est.)", Name: "X", Junk: "y".repeat(50) }, { "X-Candidate-Number": "222222" });
  assert.equal(r.status, 200, "the number works after staff corrected the name");
  const row = at(await roster(w.pc), "222222");
  assert.equal(row.Session, "09:00 (est.)"); assert.equal(row.SpeakingTime, "12:00 (est.)"); assert.equal(row.Name, "Bek B"); assert.equal(row.Junk, undefined); assert.equal(row.Confirmed, true);
});

test("somebody repeats a confirmed registration and never confirms: the first seat stays", async () => {
  const w = two([seat("222222", "Bek B", "902222222", "13:00", "10:00", { TgChats: [7] })]);
  assert.equal((await web(w.pc, "Bek B", "902222222", "09:00", "12:00")).status, 200);
  assert.equal(at(await roster(w.pc), "222222").Confirmed, false);
  const real = Date.now; Date.now = () => real() + 46 * 6e4;
  try {
    const row = at(await roster(w.pc), "222222");
    assert.ok(row, "the confirmed seat is not thrown away");
    assert.equal(row.Confirmed, true); assert.equal(row.Session, "13:00 (est.)"); assert.equal(row.SpeakingTime, "10:00 (est.)"); assert.equal(row.Before, undefined);
  } finally { Date.now = real; }
});

test("'Not me' on a repeated registration keeps the seat that was confirmed", async () => {
  const w = two([seat("222222", "Bek B", "902222222", "13:00", "10:00", { TgChats: [7] })]);
  w.pc.env.TELEGRAM_WEBHOOK_SECRET = "s";
  await web(w.pc, "Bek B", "902222222", "09:00", "12:00");
  await w.pc.call("POST", "/bot", { callback_query: { id: "1", from: { id: 7 }, data: "nm:222222", message: { message_id: 5, chat: { id: 7 } } } }, { "X-Telegram-Bot-Api-Secret-Token": "s" });
  for (let i = 0; i < 40 && at(await roster(w.pc), "222222").Before === undefined && at(await roster(w.pc), "222222").Confirmed !== true; i++) await new Promise((r) => setTimeout(r, 10));
  const row = at(await roster(w.pc), "222222");
  assert.ok(row); assert.equal(row.Confirmed, true); assert.equal(row.Session, "13:00 (est.)");
});
