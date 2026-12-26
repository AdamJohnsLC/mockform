// Times that disappear, registering with an account, teachers and their marks.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile, writeFile, mkdtemp } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { createHmac } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { adminCookie } from "./signed-in.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url)), dir = await mkdtemp(path.join(tmpdir(), "mock-teachers-"));
await writeFile(path.join(dir, "worker.mjs"), await readFile(path.join(HERE, "..", "worker.js"), "utf8"));
for (const f of ["auth.js", "marking.js", "report.js", "backup.js"]) await writeFile(path.join(dir, f), await readFile(path.join(HERE, "..", f), "utf8"));
const mod = await import(pathToFileURL(path.join(dir, "worker.mjs")).href);
const O = "https://app.test", TOKEN = "1:x", HASH = "a".repeat(64), ADMIN = { Cookie: await adminCookie(HASH) }, DAY = 864e5;

// Telegram, and a Google Sheet that keeps its lines like the real one.
let sent = [], sheet = [], sheetDown = false, blocked = new Set(), files = [];
globalThis.fetch = async (u, i) => {
  const b = typeof i.body === "string" ? JSON.parse(i.body) : {}, out = (o) => new Response(JSON.stringify(o), { status: 200, headers: { "Content-Type": "application/json" } });
  if (String(u).includes("api.telegram.org")) { if (blocked.has(b.chat_id)) return out({ ok: false, error_code: 403, description: "blocked" }); sent.push(b); return out({ ok: true, result: { message_id: 1 } }); }
  if (b.action === "search") return out({ ok: true, files });
  if (b.action === "getFile") return out({ ok: true, name: "x.html", html: "<h1>" + b.fileId + "</h1>" });
  if (sheetDown) return out({ ok: false, error: "down" });
  if (b.sheet === "Results" && b.method === "GET") return out(sheet);
  if (b.sheet === "Results" && b.method === "UPSERT") {
    const d = b.body.data, row = sheet.find((r) => r.CandidateNumber === d.CandidateNumber && r.TestID === d.TestID);
    if (row) Object.assign(row, d); else sheet.push({ ...d });
  }
  return out({ ok: true });
};
const S = (more = {}) => ({ id: "main_0900", label: "09:00", mainSeats: 10, teachers: 1, speakingEnabled: true, speakingDuration: 15, mainDuration: 150, bufferMinutes: 10, ...more });
const hours = (dayClose) => JSON.stringify({ dayStart: "08:00", dayClose, dayCloseOverride: true });
const settings = (more = {}) => ({ registration_mode: "cdi", session_config: JSON.stringify([S()]), session_day_config: hours("14:00"), test_date: new Date(Date.now() + 5 * DAY).toISOString(), ...more });
const seat = (cn, name, speak, more = {}) => ({ CandidateNumber: cn, Name: name, Phone: "99890" + cn + "1", Session: "09:00 (est.)", MainTime: "09:00 (est.)", SpeakingTime: speak ? speak + " (est.)" : "", speakingtime: speak ? speak + " (est.)" : "", ExamType: speak ? "Main" : "", Confirmed: true, Timestamp: "2026-01-0" + cn[5] + "T00:00:00.000Z", TgChats: [Number(cn)], ...more });

function site(seed = {}) {
  sent = []; sheet = []; sheetDown = false; blocked = new Set(); files = [];
  const kv = new Map(Object.entries({ Settings: settings(), TestCatalog: [{ id: "test-1", title: "Test 1" }, { id: "test-2", title: "Test 2" }], Registrations: [], ...seed }).map(([k, v]) => [k, JSON.stringify(v)]));
  const MOCK_DB = {
    async get(k, t) { const r = kv.get(k) ?? null; return r !== null && t === "json" ? JSON.parse(r) : r; }, async put(k, v) { kv.set(k, String(v)); }, async delete(k) { kv.delete(k); },
    async list({ prefix = "" } = {}) { return { keys: [...kv.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; },
  };
  const m = new Map(); let line = Promise.resolve();
  const storage = {
    async get(k) { return Array.isArray(k) ? new Map(k.filter((x) => m.has(x)).map((x) => [x, m.get(x)])) : m.get(k); },
    async put(k, v) { if (typeof k === "object") for (const x in k) m.set(x, k[x]); else m.set(k, v); }, async delete(k) { for (const x of [].concat(k)) m.delete(x); },
    async list({ prefix = "" } = {}) { return new Map([...m].filter(([k]) => k.startsWith(prefix))); }, async getAlarm() { return null; }, async setAlarm() {},
  };
  const roster = new mod.Roster({ storage, blockConcurrencyWhile: (f) => (line = line.then(f)) }, { MOCK_DB });
  const db = new DatabaseSync(":memory:");
  const sql = { exec(q, ...a) { const st = db.prepare(q), rows = /^\s*SELECT/i.test(q) ? st.all(...a) : (st.run(...a), []); return { toArray: () => rows.map((r) => ({ ...r })) }; } };
  const accounts = new mod.Accounts({ storage: { sql, transactionSync: (f) => f() } });
  const ns = (o) => ({ idFromName: (n) => n, get: () => ({ fetch: (u, i) => o.fetch(new Request(u, i)) }) });
  const env = { BOT_TOKEN: TOKEN, ADMIN_PASSWORD_HASH: HASH, GAS_SECRET: "t", __docDelay: 0, MOCK_DB, ROSTER: ns(roster), ACCOUNTS: ns(accounts) };
  const jobs = [], ctx = { waitUntil(p) { jobs.push(Promise.resolve(p).catch((e) => console.error(e))); }, passThroughOnException() {} };
  const drain = async () => { while (jobs.length) await Promise.all(jobs.splice(0)); };
  const call = async (method, p, body, headers = {}, wait = true) => {
    const res = await mod.default.fetch(new Request(O + p, { method, headers: { "Content-Type": "application/json", Origin: O, ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) }), env, ctx);
    const json = await res.json().catch(() => null); if (wait) await drain();
    return { status: res.status, json };
  };
  const rows = async () => (await call("GET", "/api/?sheet=Registrations", null, ADMIN)).json;
  const save = (Settings) => call("POST", "/api/?sheet=Settings", { data: { Settings } }, ADMIN);
  const cron = async () => { await mod.default.scheduled({}, env, ctx); await drain(); };
  return { env, call, rows, save, cron, drain, kv, accounts: (b) => call("GET", "/api/admin/accounts", null, ADMIN), roster: (key) => roster.read(key).then((r) => JSON.parse(r)) };
}
function tg(id, name = "Ali") {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), query_id: "x", user: JSON.stringify({ id, first_name: name }) });
  p.set("hash", createHmac("sha256", createHmac("sha256", "WebAppData").update(TOKEN).digest()).update([...p].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => k + "=" + v).join("\n")).digest("hex"));
  return { "X-Telegram-Init-Data": p.toString() };
}
const speaks = (list) => Object.fromEntries(list.map((r) => [r.CandidateNumber, r.SpeakingTime.slice(0, 5)]));
const told = (id) => sent.filter((m) => m.chat_id === id).map((m) => m.text);

// ------------------------------------------------------------------ times that are gone
test("speaking ends earlier: whoever had a later time gets the nearest free one and a message", async () => {
  const s = site({ Registrations: [seat("100001", "Ali", "12:00"), seat("100002", "Bek", "13:00"), seat("100003", "Vali", "13:45")] });
  const r = await s.save({ session_day_config: hours("13:00") });
  assert.deepEqual(speaks(await s.rows()), { 100001: "12:00", 100002: "12:45", 100003: "12:30" });
  assert.deepEqual(r.json.seats.moves.map((m) => [m.cn, m.from.speak, m.to.speak]), [["100002", "13:00", "12:45"], ["100003", "13:45", "12:30"]]);
  assert.deepEqual(r.json.seats.told.sort(), ["100002", "100003"]);
  assert.equal(told(100001).length, 0); assert.equal(told(100002).length, 1);
  assert.match(told(100002)[0], /speaking time has changed[\s\S]*<s>13:00<\/s> → <b>12:45<\/b>/);
  assert.match(sent.find((m) => m.chat_id === 100002).reply_markup.inline_keyboard[0][0].web_app.url, /\/mini$/);
  assert.match(told(85075658)[0], /2 seats were moved/);
  const row = (await s.rows())[1]; assert.equal(row.speakingtime, "12:45 (est.)"); assert.equal(row.Session, "09:00 (est.)"); assert.equal(row.ExamType, "Main");
  sent = []; await s.cron(); assert.equal(sent.filter((m) => /has changed/.test(m.text)).length, 0, "told once");
});
test("the admin sees who would move before anything is saved", async () => {
  const s = site({ Registrations: [seat("100002", "Bek", "13:00")] });
  const r = (await s.call("POST", "/api/admin/seatcheck", { Settings: { session_day_config: hours("13:00") } }, ADMIN)).json;
  assert.equal(r.moves[0].to.speak, "12:45"); assert.equal(sent.length, 0);
  assert.deepEqual(speaks(await s.rows()), { 100002: "13:00" });
  assert.equal((await s.call("POST", "/api/admin/seatcheck", { Settings: {} })).status, 403);
});
test("no free time left: the candidate gets one apology and the next free time, the admin knows", async () => {
  const s = site({ Registrations: [seat("100001", "Ali", "12:00"), seat("100002", "Bek", "13:00")], Settings: settings({ session_config: JSON.stringify([S({ bufferMinutes: 10 })]) }) });
  const r = await s.save({ session_day_config: JSON.stringify({ dayStart: "11:45", dayClose: "12:15", dayCloseOverride: true }) });
  assert.deepEqual(speaks(await s.rows()), { 100001: "12:00", 100002: "11:45" });
  const again = await s.save({ session_day_config: JSON.stringify({ dayStart: "12:00", dayClose: "12:15", dayCloseOverride: true }) });
  assert.equal(r.json.seats.stuck.length, 0); assert.deepEqual(again.json.seats.stuck.map((m) => [m.cn, m.why]), [["100002", "speaking"]]);
  assert.equal(told(100002).length, 2); assert.match(told(100002)[1], /We are sorry: there is no free speaking time[\s\S]*Speaking: <s>11:45<\/s>[\s\S]*come to your test as planned/);
  assert.match(told(85075658).at(-2), /No free speaking time for 1 person/); assert.match(told(85075658).at(-1), /No speaking time left[\s\S]*Bek[\s\S]*We are sorry/); assert.ok(!sent.at(-1).text.includes("undefined"));
  await mark(s, { at: Date.now() - 36e5, fewer: false }); await s.cron(); await s.cron(); assert.equal(told(100002).length, 2, "said once");
  await s.save({ session_day_config: JSON.stringify({ dayStart: "12:00", dayClose: "12:30", dayCloseOverride: true }) });
  assert.deepEqual(speaks(await s.rows()), { 100001: "12:00", 100002: "12:15" }); assert.match(told(100002)[2], /<s>11:45<\/s> → <b>12:15<\/b>/); assert.equal((await s.rows())[1].NoSeat, undefined);
});
test("one examiner instead of two: the later booking moves, the first stays", async () => {
  const s = site({ Settings: settings({ session_config: JSON.stringify([S({ teachers: 2 })]) }), Registrations: [seat("100002", "Late", "12:00"), seat("100001", "First", "12:00")] });
  await s.save({ session_config: JSON.stringify([S({ teachers: 1 })]) });
  assert.deepEqual(speaks(await s.rows()), { 100001: "12:00", 100002: "11:45" });
});
test("a session with another hour keeps its people; a session taken away sends them to the nearest", async () => {
  const B = S({ id: "main_1300", label: "13:00" });
  const s = site({ Settings: settings({ session_config: JSON.stringify([S(), B]), session_day_config: hours("18:00") }), Registrations: [seat("100001", "Ali", "12:00"), { ...seat("100002", "Bek", "10:00"), Session: "13:00 (est.)", MainTime: "13:00 (est.)" }] });
  await s.save({ session_config: JSON.stringify([S(), { ...B, label: "14:00" }]) });
  let row = (await s.rows())[1]; assert.equal(row.Session, "14:00 (est.)"); assert.equal(row.MainTime, "14:00 (est.)"); assert.equal(row.SpeakingTime, "10:00 (est.)");
  assert.match(told(100002)[0], /test time has changed[\s\S]*<s>13:00<\/s> → <b>14:00<\/b>/);
  await s.save({ session_config: JSON.stringify([S()]) });
  row = (await s.rows())[1]; assert.equal(row.Session, "09:00 (est.)"); assert.equal(row.SpeakingTime, "08:30 (est.)"); assert.equal(row.ExamType, "Speaking");
});
test("speaking switched off: the time is removed and the candidate knows", async () => {
  const s = site({ Registrations: [seat("100001", "Ali", "12:00")] });
  await s.save({ session_config: JSON.stringify([S({ speakingEnabled: false, teachers: 0 })]) });
  const [row] = await s.rows(); assert.equal(row.SpeakingTime, ""); assert.equal(row.ExamType, ""); assert.match(told(100001)[0], /not part of your session/);
});
test("after the test nobody is moved or written to", async () => {
  const s = site({ Settings: settings({ test_date: new Date(Date.now() - 1.2 * DAY).toISOString() }), Registrations: [seat("100002", "Bek", "13:00")] });
  await s.save({ session_day_config: hours("12:00") });
  assert.deepEqual(speaks(await s.rows()), { 100002: "13:00" }); assert.equal(told(100002).length, 0);
});
test("somebody the bot cannot reach is named to the admin", async () => {
  const s = site({ Registrations: [seat("100002", "Bek", "13:00"), seat("100003", "Vali", "13:15", { TgChats: [] })] }); blocked.add(100002);
  const r = await s.save({ session_day_config: hours("13:00") });
  assert.deepEqual(r.json.seats.failed.sort(), ["100002", "100003"]); assert.match(told(85075658)[0], /Not told, please call them[\s\S]*Bek[\s\S]*Vali/);
});
test("a time booked from an old page is refused, and a gone one is mended every hour", async () => {
  const s = site({ Registrations: [seat("100002", "Bek", "13:30")], Settings: settings({ session_day_config: hours("13:00") }) });
  assert.equal((await s.call("POST", "/api/change-speaking-slot", { CandidateNumber: "100002", Phone: "998901000021", NewSpeakingTime: "13:15" })).status, 409);
  await s.cron(); assert.deepEqual(speaks(await s.rows()), { 100002: "12:45" }); assert.equal(told(100002).length, 1);
});
test("many people: everybody is told once, in groups", async () => {
  const list = Array.from({ length: 30 }, (_, i) => seat(String(200000 + i), "P" + i, "13:00"));
  const s = site({ Settings: settings({ session_config: JSON.stringify([S({ teachers: 30, mainSeats: 40 })]) }), Registrations: list });
  const r = await s.save({ session_day_config: hours("13:00") });
  assert.equal(r.json.seats.moves.length, 30); assert.equal(r.json.seats.left, 10);
  assert.equal((await s.call("POST", "/api/admin/seatnotices", {}, ADMIN)).json.left, 0);
  assert.ok(list.every((x) => told(x.TgChats[0]).length === 1));
});

test("a session taken away never overfills the one that stays", async () => {
  const A = S({ mainSeats: 3 }), B = S({ id: "main_1300", label: "13:00", mainSeats: 3 }), b = (cn, name) => ({ ...seat(cn, name, ""), Session: "13:00 (est.)", MainTime: "" });
  const s = site({ Settings: settings({ session_config: JSON.stringify([A, B]), session_day_config: hours("18:00") }), Registrations: [seat("100001", "Ali", "12:00"), seat("100002", "Bek", "12:15"), b("100003", "Vali"), b("100004", "Gani")] });
  const r = await s.save({ session_config: JSON.stringify([A]) }); await s.cron();
  const at = (await s.rows()).map((x) => x.Session.slice(0, 5)); assert.equal(at.filter((x) => x === "09:00").length, 3);
  assert.deepEqual(r.json.seats.stuck.map((m) => [m.cn, m.why]), [["100004", "session"]]);
});

const twoDays = () => { const A = S({ mainSeats: 2, teachers: 2 }), B = S({ id: "main_1300", label: "13:00", mainSeats: 3, teachers: 2 }), b = (cn, name, t) => ({ ...seat(cn, name, t), Session: "13:00 (est.)", MainTime: "13:00 (est.)", ExamType: "Speaking" });
  return { A, B, s: site({ Settings: settings({ session_config: JSON.stringify([A, B]), session_day_config: hours("18:00") }), Registrations: [seat("100001", "Ali", "12:00"), b("100003", "Vali", "10:00"), b("100004", "Gani", "10:15")] }) }; };
test("no seat after a session was removed: one apology, no reminder, and the next free seat", async () => {
  const { A, s } = twoDays(), r = await s.save({ session_config: JSON.stringify([A]) });
  assert.deepEqual(r.json.seats.sorry, ["100004"]); assert.equal(told(100004).length, 1);
  assert.match(told(100004)[0], /We are sorry: your session was cancelled[\s\S]*We apologise[\s\S]*Gani[\s\S]*<s>13:00<\/s>[\s\S]*<s>10:15<\/s>/);
  assert.equal(sent.find((m) => m.chat_id === 100004).reply_markup.inline_keyboard[0][0].callback_data, "cx:100004");
  assert.match(told(100003)[0], /test time has changed/); assert.match(told(85075658)[0], /1 seat was moved[\s\S]*No seat left for 1 person/);
  await mark(s, { at: Date.now() - 36e5, fewer: false }); await s.cron(); assert.equal(told(100004).length, 1);
  const me = (await s.call("GET", "/api/account/me", null, tg(100004, "Gani"))).json.seats[0]; assert.equal(me.noSeat, "session");
  assert.ok(!(await s.rows()).some((x) => x.NoSeat && x.CandidateNumber !== "100004"));
  const rem = await s.call("POST", "/api/admin/reminders", {}, ADMIN); assert.equal(rem.status, 200); assert.equal(told(100003).length, 2, "the others are reminded"); assert.equal(told(100004).filter((t) => /cancelled/.test(t)).length, told(100004).length, "nothing that says come");
  // somebody gives a seat back
  await s.call("DELETE", "/api/Phone/998901000011?sheet=Registrations", null, ADMIN); await s.cron();
  const row = (await s.rows()).find((x) => x.CandidateNumber === "100004"); assert.equal(row.Session, "09:00 (est.)"); assert.equal(row.NoSeat, undefined);
  assert.match(told(100004).at(-1), /You have a seat again[\s\S]*Test: <b>09:00<\/b>/);
});
test("a free speaking time chosen on the site ends the waiting", async () => {
  const { s } = twoDays(), rows = await s.rows(); rows[1].NoSeat = "speaking"; await s.env.MOCK_DB.put("Registrations", JSON.stringify(rows));
  const r = await s.call("POST", "/api/change-speaking-slot", { CandidateNumber: "100003", Phone: "998901000031", NewSpeakingTime: "10:45" }, ADMIN);
  assert.equal(r.status, 200, JSON.stringify(r.json)); const row = (await s.rows()).find((x) => x.CandidateNumber === "100003"); assert.equal(row.SpeakingTime, "10:45 (est.)"); assert.equal(row.NoSeat, undefined);
});
test("the removed session comes back: they have their old seat and are told", async () => {
  const { A, B, s } = twoDays(); await s.save({ session_config: JSON.stringify([A]) }); await s.save({ session_config: JSON.stringify([A, B]) });
  const row = (await s.rows()).find((x) => x.CandidateNumber === "100004"); assert.equal(row.Session, "13:00 (est.)"); assert.equal(row.SpeakingTime, "10:15 (est.)"); assert.equal(row.NoSeat, undefined);
  assert.equal(told(100004).length, 2); assert.match(told(100004)[1], /You have a seat again[\s\S]*<b>13:00<\/b>[\s\S]*<b>10:15<\/b>/);
});

// ------------------------------------------------------------------ the number of teachers
const teach = (n, more = {}) => JSON.stringify([S({ teachers: n, ...more })]), auto = JSON.stringify({ dayStart: "08:00", dayClose: "", dayCloseOverride: false });
const mark = (s, v) => s.env.ROSTER.get().fetch("https://r/", { method: "POST", body: JSON.stringify({ op: "put", key: "TimetableMark", value: JSON.stringify(v) }) });
test("three teachers become one: the first keeps the time, the others get the nearest and a message", async () => {
  const s = site({ Settings: settings({ session_config: teach(3) }), Registrations: [seat("100003", "Third", "12:00"), seat("100001", "First", "12:00"), seat("100002", "Second", "12:00"), seat("100004", "Alone", "13:00")] });
  const ask = (await s.call("POST", "/api/admin/seatcheck", { Settings: { session_config: teach(1) } }, ADMIN)).json;
  assert.deepEqual(ask.moves.map((m) => [m.cn, m.to.speak, m.crowd]), [["100003", "12:15", true], ["100002", "11:45", true]]);
  const r = await s.save({ session_config: teach(1) });
  assert.deepEqual(speaks(await s.rows()), { 100001: "12:00", 100002: "11:45", 100003: "12:15", 100004: "13:00" });
  assert.deepEqual([1, 2, 3, 4].map((n) => told(100000 + n).length), [0, 1, 1, 0]); assert.equal(r.json.seats.moves.length, 2);
  assert.match(told(100002)[0], /not free any more[\s\S]*<s>12:00<\/s> → <b>11:45<\/b>/); assert.match(told(85075658)[0], /fewer teachers/);
  sent = []; await s.cron(); assert.equal(sent.filter((m) => /has changed/.test(m.text)).length, 0);
});
test("three become two: only the one who doesn't fit moves", async () => {
  const s = site({ Settings: settings({ session_config: teach(3) }), Registrations: ["100001", "100002", "100003"].map((c) => seat(c, "P" + c, "12:00")) });
  await s.save({ session_config: teach(2) }); assert.deepEqual(speaks(await s.rows()), { 100001: "12:00", 100002: "12:00", 100003: "11:45" });
});
test("more teachers move nobody, also when the end of the day is worked out", async () => {
  for (const day of [hours("14:00"), auto]) {
    const s = site({ Settings: settings({ session_config: teach(1), session_day_config: day }), Registrations: [seat("100001", "Ali", "12:00"), seat("100002", "Bek", "13:45")] });
    assert.equal((await s.call("POST", "/api/admin/seatcheck", { Settings: { session_config: teach(4) } }, ADMIN)).json.moves.length, 0);
    const r = await s.save({ session_config: teach(4) }); await s.cron();
    assert.equal(r.json.seats.moves.length, 0); assert.deepEqual(speaks(await s.rows()), { 100001: "12:00", 100002: "13:45" }); assert.equal(sent.filter((m) => /has changed|moved/.test(m.text)).length, 0);
    // the kept end is known to the page, and that time can still be booked
    assert.equal(r.json.seats.keep, day === auto ? "14:00" : "");
    assert.equal((await s.call("POST", "/api/change-speaking-slot", { CandidateNumber: "100001", Phone: "998901000011", NewSpeakingTime: "13:45" })).status, 200);
  }
});
test("the kept end goes away when nobody needs it", async () => {
  const s = site({ Settings: settings({ session_config: teach(1), session_day_config: auto }), Registrations: [seat("100002", "Bek", "13:45")] });
  assert.equal((await s.save({ session_config: teach(4) })).json.seats.keep, "14:00");
  assert.equal((await s.save({ session_config: teach(1) })).json.seats.keep, "");
});
test("fewer teachers on a worked-out day: the day gets longer and everybody finds a time", async () => {
  const list = Array.from({ length: 10 }, (_, i) => seat(String(200000 + i), "P" + i, i < 5 ? "12:00" : "12:15"));
  const s = site({ Settings: settings({ session_config: teach(5), session_day_config: auto }), Registrations: list });
  const r = await s.save({ session_config: teach(1) }), times = Object.values(speaks(await s.rows()));
  assert.equal(r.json.seats.stuck.length, 0); assert.equal(new Set(times).size, 10); assert.equal(r.json.seats.moves.length, 8);
});
test("as many teachers as before: a time with too many people is left alone", async () => {
  const s = site({ Registrations: [seat("100001", "Ali", "12:00"), seat("100002", "Bek", "12:00")] });
  assert.equal((await s.save({ session_day_config: hours("15:00") })).json.seats.moves.length, 0); await s.cron();
  assert.deepEqual(speaks(await s.rows()), { 100001: "12:00", 100002: "12:00" }); assert.equal(sent.filter((m) => /has changed|moved/.test(m.text)).length, 0);
  assert.equal((await s.call("POST", "/api/admin/seatcheck", { Settings: {} }, ADMIN)).json.moves.length, 1, "the admin sees it");
  assert.equal((await s.call("POST", "/api/admin/seatfix", {}, ADMIN)).json.moves.length, 1); assert.equal(told(100002).length, 1);
});
test("a change that was cut short is finished by the hourly run, not in its first minutes", async () => {
  const s = site({ Registrations: [seat("100001", "Ali", "12:00"), seat("100002", "Bek", "12:00")] });
  await mark(s, { at: Date.now(), fewer: true }); await s.cron(); assert.equal(speaks(await s.rows())["100002"], "12:00");
  await mark(s, { at: Date.now() - 36e5, fewer: true }); await s.cron(); assert.equal(speaks(await s.rows())["100002"], "11:45"); assert.equal(told(100002).length, 1);
});

// ------------------------------------------------------------------ registering needs an account
const form = (name, phone, speak = "12:00") => ({ data: { Name: name, Phone: "998" + phone, Session: "09:00 (est.)", MainTime: "09:00 (est.)", SpeakingTime: speak + " (est.)", School: "Other", Timestamp: new Date().toISOString() } });
test("no account, no seat; with one the seat is confirmed at once", async () => {
  const s = site(), post = (b, h) => s.call("POST", "/api/?sheet=Registrations", b, h);
  assert.equal((await post(form("Ali V", "901111111"))).json.error, "SIGN_IN"); assert.equal((await s.rows()).length, 0);
  assert.equal((await post(form("Ali V", "901111111"), { "X-Telegram-Init-Data": "nonsense" })).status, 401);
  const r = await post(form("Ali V", "901111111"), tg(501));
  assert.equal(r.status, 201); assert.equal(r.json.confirmed, true);
  assert.deepEqual((await s.roster("Registrations"))[0].TgChats, [501]); assert.match(told(501)[0], /Ali V/);
  assert.equal((await post(form("Ali V", "901111111", "12:15"), tg(501))).json.updated, 1, "the same person changes the own seat");
  assert.equal((await post(form("Ali V", "901111111", "12:30"), tg(502))).json.error, "TAKEN_BY_OTHER_CHAT");
  for (const [i, t] of ["12:30", "12:45", "13:00"].entries()) assert.equal((await post(form("Kid " + "ABC"[i], "90222222" + i, t), tg(501))).status, 201);
  assert.equal((await post(form("Kid D", "902222229", "13:15"), tg(501))).json.error, "TOO_MANY");
});

// ------------------------------------------------------------------ teachers
const taken = (cn, more = {}) => ({ CandidateNumber: cn, Name: "Ali", Listening: "6,5", Reading: "7,0", Writing: "-", Speaking: "-", Overall: "-", TestID: "test-1", Timestamp: new Date(Date.now() - 36e5).toISOString(), ...more });
async function school(more = {}) {
  const s = site({ Registrations: [seat("100001", "Ali", "12:00"), seat("100002", "Bek", "12:15")], Results: [taken("100001")], "tg:100001": { g: ["100001"] }, "tg:100002": { g: ["100002"] }, ...more });
  sheet = JSON.parse(s.kv.get("Results"));
  await s.call("GET", "/api/account/me", null, tg(900, "Teacher")); await s.call("GET", "/api/account/me", null, tg(100001, "Ali"));
  const on = (id, v) => s.call("POST", "/api/admin/teacher", { id, on: v }, ADMIN), mark = (h, ...m) => s.call("POST", "/api/teacher/mark", { marks: m.map(([cn, testId, field, band]) => ({ cn, testId, field, band })) }, h);
  return Object.assign(s, { on, mark, T: tg(900, "Teacher") });
}
test("a result file: from the site's own store to the bot, the teacher and the account, without Drive", async () => {
  const s = await school(), real = globalThis.fetch, up = [], asked = []; await s.on(900, true);
  s.kv.set("testkey:test-1", JSON.stringify({ testId: "test-1", listening: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [i + 1, "word" + (i + 1)])) }));
  globalThis.fetch = async (u, i) => {
    if (i.body instanceof FormData) { up.push({ chat: i.body.get("chat_id"), name: i.body.get("document").name, html: await i.body.get("document").text() }); return new Response(JSON.stringify({ ok: true, result: { document: { file_id: "F1" } } })); }
    const b = JSON.parse(i.body); if (b.action || b.html) asked.push(b.action || "save"); return b.html ? new Response(JSON.stringify({ ok: true })) : real(u, i);
  };
  try {
    const paper = { CandidateNumber: "100001", TestID: "test-1", AttemptID: "aaaaaaaa-1", First: "Ali", Last: "V", Answers: { listening: { answers: { 1: "word1" } } }, Writing: { task1: "My first essay", task2: "My second essay" } };
    assert.equal((await s.call("POST", "/api/results/report", paper)).json.ok, true); assert.deepEqual(asked, ["save"]);
    const ali = tg(100001, "Ali"), ask = () => s.call("POST", "/api/tg/document", { cn: "100001" }, ali);
    assert.equal((await ask()).status, 200); assert.equal(up.length, 1); assert.equal(up[0].chat, "100001"); assert.match(up[0].name, /^IELTS_100001_Ali_V_L1_R0_/); assert.match(up[0].html, /My second essay/);
    sent.length = 0; await ask(); assert.equal(up.length, 1, "the second time Telegram has it already"); assert.equal(sent[0].document, "F1");
    await s.call("POST", "/api/results/report", { ...paper, AttemptID: "aaaaaaaa-2", Writing: { task1: "Newer" } }); await ask(); assert.equal(up.length, 2); assert.match(up[1].html, /Newer/);
    assert.match((await s.call("GET", "/api/teacher/paper?cn=100001&test=test-1", null, s.T)).json.html, /Newer/);
    assert.equal((await s.call("GET", "/api/account/me", null, ali)).json.tests.find((t) => t.testId === "test-1").file, true);
    const page = (cn, h) => mod.default.fetch(new Request(O + "/api/account/file?cn=" + cn + "&test=test-1", { headers: h }), s.env, { waitUntil() {} });
    const mine = await page("100001", ali); assert.equal(mine.status, 200); assert.match(await mine.text(), /Newer/); assert.match(mine.headers.get("Content-Security-Policy"), /^sandbox allow-scripts/);
    assert.equal((await page("100001", tg(100002, "Bek"))).status, 403, "nobody else's"); assert.equal((await page("100001", {})).status, 401);
    assert.ok(!asked.includes("search") && !asked.includes("getFile"), "Drive was not asked");
  } finally { globalThis.fetch = real; }
});
test("the admin sees the accounts and switches a teacher on and off", async () => {
  const s = await school();
  assert.equal((await s.call("GET", "/api/admin/accounts")).status, 403); assert.equal((await s.call("POST", "/api/admin/teacher", { id: 900, on: true }, s.T)).status, 403);
  assert.equal((await s.call("GET", "/api/teacher/list", null, s.T)).json.error, "NOT_A_TEACHER"); assert.equal((await s.call("GET", "/api/teacher/list")).json.error, "SIGN_IN");
  const people = (await s.accounts()).json.people; assert.deepEqual(people.map((p) => [p.id, p.teacher]).sort(), [[100001, false], [900, false]]);
  assert.deepEqual(people.find((p) => p.id === 100001).names, ["Ali"]);
  assert.equal((await s.on(900, true)).json.told, true); assert.match(told(900)[0], /mark tests now/);
  assert.equal((await s.call("GET", "/api/teacher/list", null, s.T)).status, 200); assert.equal((await s.call("GET", "/api/account/info", null, s.T)).json.user.teacher, true);
  await s.on(900, true); assert.equal(told(900).length, 1, "told once");
  await s.on(900, false); assert.equal((await s.mark(s.T, ["100001", "test-1", "writing", "6"])).status, 403);
  assert.equal((await s.on(12345, true)).status, 404);
});
test("a mark reaches the candidate's page and the sheet at once, the overall band by itself", async () => {
  const s = await school(); await s.on(900, true);
  let r = await s.mark(s.T, ["100001", "test-1", "writing", "6.5"]); assert.deepEqual(r.json.rows, [{ cn: "100001", testId: "test-1", writing: "6,5", speaking: "-", overall: "-" }]);
  r = await s.mark(s.T, ["100001", "test-1", "speaking", "7"]); assert.equal(r.json.rows[0].overall, "7,0"); // 6.75
  const [mine] = (await s.call("GET", "/api/account/me", null, tg(100001, "Ali"))).json.tests; assert.deepEqual([mine.writing, mine.speaking, mine.overall], ["6,5", "7,0", "7,0"]);
  const open = (await s.call("POST", "/api/results/view", { cn: "100001", phone: "998901000011" })).json.results[0]; assert.equal(open.overall, "7,0");
  assert.equal(sheet.length, 1); assert.deepEqual([sheet[0].Writing, sheet[0].Speaking, sheet[0].Overall, sheet[0].Listening], ["6,5", "7,0", "7,0", "6,5"]);
  const line = (await s.call("GET", "/api/teacher/list", null, s.T)).json.rows.find((x) => x.testId === "test-1"); assert.deepEqual(line.by, { writing: "Teacher", speaking: "Teacher" });
  assert.ok(!JSON.stringify((await s.call("GET", "/api/teacher/list", null, s.T)).json).includes("99890"), "no phone numbers on the marking page");
  r = await s.mark(s.T, ["100001", "test-1", "speaking", ""]); assert.equal(r.json.rows[0].overall, "-"); assert.equal(sheet[0].Overall, "-");
});
test("overall band: a quarter goes up to the half, three quarters to the next band", async () => {
  const s = await school(); await s.on(900, true);
  const all = async (w, sp) => (await s.mark(s.T, ["100001", "test-1", "writing", w], ["100001", "test-1", "speaking", sp])).json.rows[0].overall;
  assert.equal(await all("6", "5.5"), "6,5"); assert.equal(await all("5.5", "5.5"), "6,0"); assert.equal(await all("7", "6.5"), "7,0"); assert.equal(await all("6.5", "6"), "6,5");
});
test("wrong bands and unknown people are refused one by one, the rest is saved", async () => {
  const s = await school(); await s.on(900, true);
  const r = await s.mark(s.T, ["100001", "test-1", "writing", "6.3"], ["100001", "test-1", "speaking", "10"], ["999999", "test-1", "writing", "6"], ["100001", "test-2", "writing", "6"], ["100001", "test-1", "listening", "9"], ["100002", "", "writing", "6"], ["100001", "test-1", "speaking", "6,5"]);
  assert.deepEqual(r.json.refused.map((x) => x.error), ["BAND", "BAND", "NOT_FOUND", "NOT_FOUND", "BAND", "NOT_STARTED"]); assert.equal(r.json.rows[0].speaking, "6,5");
  assert.equal((await s.call("POST", "/api/teacher/mark", { marks: [] }, { ...s.T, Origin: "https://evil.test" })).status, 403);
});
test("a mark typed in the Google Sheet reaches the candidate's page, and the later mark counts", async () => {
  const s = await school(); await s.on(900, true);
  sheet[0].Writing = "5,5"; sheet[0].Speaking = "6,0";
  const ask = async () => (await s.call("GET", "/api/account/me", null, tg(100001, "Ali"))).json;
  const real = Date.now; let ahead = 4 * 6e4; Date.now = () => real() + ahead;
  try {
    assert.equal((await ask()).checking, true); const t = (await ask()).tests[0]; assert.deepEqual([t.writing, t.speaking, t.overall], ["5,5", "6,0", "6,5"]);
    await s.mark(s.T, ["100001", "test-1", "writing", "7"]); assert.equal(sheet[0].Writing, "7,0");
    ahead += 5 * 6e4; sheet[0].Writing = "8,0"; await s.call("GET", "/api/?sheet=Results", null, ADMIN); assert.equal((await ask()).tests[0].writing, "8,0", "corrected in the sheet afterwards");
  } finally { Date.now = real; }
});
test("the sheet does not answer: the mark stays and goes there with the next hourly run", async () => {
  const s = await school(); await s.on(900, true); sheetDown = true;
  await s.mark(s.T, ["100001", "test-1", "writing", "7"]); sheetDown = false; assert.equal(sheet[0].Writing, "-");
  await s.call("GET", "/api/?sheet=Results", null, ADMIN); // reading the old sheet must not take it away
  assert.equal((await s.call("GET", "/api/account/me", null, tg(100001, "Ali"))).json.tests[0].writing, "7,0");
  await s.cron(); assert.equal(sheet[0].Writing, "7,0");
});
test("marks typed quickly one after another: the last one is in the sheet", async () => {
  const s = await school(); await s.on(900, true);
  for (const b of ["5", "5.5", "6", "6.5"]) await s.call("POST", "/api/teacher/mark", { marks: [{ cn: "100001", testId: "test-1", field: "writing", band: b }] }, s.T, false);
  await s.drain(); assert.equal(sheet[0].Writing, "6,5"); assert.equal((await s.call("GET", "/api/account/me", null, tg(100001, "Ali"))).json.tests[0].writing, "6,5");
});
test("speaking before the test: the mark waits and joins the test when it is handed in", async () => {
  const s = await school(); await s.on(900, true);
  let row = (await s.call("GET", "/api/teacher/list", null, s.T)).json.rows.find((x) => x.cn === "100002"); assert.deepEqual([row.state, row.testId, row.speakAt], ["waiting", "", "12:15"]);
  await s.mark(s.T, ["100002", "", "speaking", "7.5"]);
  row = (await s.call("GET", "/api/teacher/list", null, s.T)).json.rows.find((x) => x.cn === "100002"); assert.equal(row.speaking, "7,5");
  const id = (await s.call("POST", "/api/tests/assign", { candidateNumber: "100002" })).json.testId;
  row = (await s.call("GET", "/api/teacher/list", null, s.T)).json.rows.find((x) => x.cn === "100002"); assert.deepEqual([row.state, row.testId, row.speaking], ["taking", id, "7,5"]);
  await s.call("POST", "/api/results/submit", { CandidateNumber: "100002", TestID: id, AttemptID: "attempt-0001", Listening: "6,0", Reading: "6,0" });
  const [t] = (await s.call("GET", "/api/account/me", null, tg(100002, "Bek"))).json.tests; assert.equal(t.speaking, "7,5");
  await s.cron(); assert.equal(sheet.find((x) => x.CandidateNumber === "100002").Speaking, "7,5");
});
test("Listening handed in again does not remove the teacher's marks", async () => {
  const s = await school(); await s.on(900, true); await s.mark(s.T, ["100001", "test-1", "writing", "7"], ["100001", "test-1", "speaking", "7"]);
  await s.call("POST", "/api/results/submit", { CandidateNumber: "100001", TestID: "test-1", AttemptID: "attempt-0002", Listening: "8,0", Reading: "8,0" });
  const [t] = (await s.call("GET", "/api/account/me", null, tg(100001, "Ali"))).json.tests; assert.deepEqual([t.writing, t.speaking, t.listening], ["7,0", "7,0", "8,0"]);
});
test("the teacher reads what was written; a candidate cannot", async () => {
  const s = await school(); await s.on(900, true);
  assert.equal((await s.call("GET", "/api/teacher/paper?cn=100001&test=test-1", null, s.T)).json.error, "NOT_YET");
  files = [{ id: "doc1", created: new Date().toISOString() }];
  assert.equal((await s.call("GET", "/api/teacher/paper?cn=100001&test=test-1", null, s.T)).json.html, "<h1>doc1</h1>");
  assert.equal((await s.call("GET", "/api/teacher/paper?cn=100001&test=test-1", null, tg(100001))).status, 403);
});
test("teachers are in the backups, and deleting the account ends it", async () => {
  const s = await school(); await s.on(900, true);
  const copies = (await s.call("POST", "/api/admin/backups", {}, ADMIN)).json; assert.equal(copies.ok, true);
  const op = (b) => s.env.ACCOUNTS.get().fetch("https://a/", { method: "POST", body: JSON.stringify(b) }).then((r) => r.json()).then((r) => r.value), data = await op({ op: "dump" });
  assert.equal(data.teachers.length, 1); await op({ op: "remove", uid: 900 }); assert.equal(await op({ op: "teacher", uid: 900 }), false);
  await op({ op: "load", data }); assert.equal(await op({ op: "teacher", uid: 900 }), true);
  delete data.teachers; await op({ op: "load", data }); assert.equal(await op({ op: "teacher", uid: 900 }), true, "an older copy without teachers changes nothing");
});

// ------------------------------------------------------------------ what candidates get, for the admins
const ADM = 85075658, copiesOf = (id) => sent.filter((m) => m.chat_id === id && /^👁 <b>/.test(m.text));
test("main session moved: every admin gets one copy with the message and everybody who got it", async () => {
  const s = site({ Settings: settings({ admin_chat_ids: "[777001]" }), Registrations: [seat("100001", "Ali", "12:15"), seat("100002", "Bek", "12:30"), seat("100003", "Vali", "12:45")] });
  blocked.add(100003);
  await s.save({ session_config: JSON.stringify([S({ label: "09:10" })]) });
  for (const id of [ADM, 777001]) {
    const c = copiesOf(id); assert.equal(c.length, 1); assert.equal(c[0].disable_notification, true);
    assert.match(c[0].text, /Test time changed<\/b>\nSent to 2 people:/); assert.match(c[0].text, /Ali · <code>100001/); assert.match(c[0].text, /Bek · <code>100002/);
    assert.ok(!c[0].text.includes("Vali"), "not delivered, so not a copy"); assert.match(c[0].text, /Buttons: Choose another time/);
  }
  assert.ok(copiesOf(ADM)[0].text.includes(told(100001)[0]), "word for word"); assert.match(told(ADM)[0], /3 seats were moved[\s\S]*Not told[\s\S]*Vali/);
});
test("the admin's messages, reminders, broadcasts and cancellations are copied; the switch stops it", async () => {
  const s = site({ Registrations: [seat("100001", "Ali", "12:00"), seat("100002", "Bek", "13:00")] });
  const act = (action, more) => s.call("POST", "/api/admin/candidate", { cn: "100001", action, ...more }, ADMIN);
  assert.equal((await act("message", { text: "Bring <ID>" })).json.ok, true);
  assert.match(copiesOf(ADM)[0].text, /Message from the test centre[\s\S]*Sent to Ali[\s\S]*Bring &lt;ID&gt;/);
  sent = []; await s.call("POST", "/api/admin/broadcast", { text: "Doors open at 8" }, ADMIN);
  assert.equal(copiesOf(ADM).length, 1); assert.match(copiesOf(ADM)[0].text, /Broadcast[\s\S]*Sent to 2 people[\s\S]*Doors open at 8/);
  sent = []; await act("remind"); assert.match(copiesOf(ADM)[0].text, /Test reminder[\s\S]*Buttons: ✅ I will be there · I can't come/); assert.ok(copiesOf(ADM)[0].text.includes(told(100001)[0]));
  sent = []; await s.call("POST", "/api/tg/cancel", { cn: "100002" }, tg(100002)); assert.match(told(ADM)[0], /cancelled by the candidate[\s\S]*They received:/); assert.equal(told(ADM).length, 1);
  assert.equal((await s.call("POST", "/api/admin/bot-admins", { ids: [], notify: false, copies: false }, ADMIN)).status, 200);
  sent = []; await act("message", { text: "Hi" }); await act("cancel"); assert.equal(told(100001).length, 2); assert.equal(told(ADM).length, 0);
  assert.ok(!JSON.stringify((await s.call("GET", "/api/?sheet=Settings")).json).includes("notify_admin"));
});
test("a sign-in message is never copied", async () => {
  const s = site({}); s.env.TELEGRAM_WEBHOOK_SECRET = "hook";
  await s.call("POST", "/bot", { message: { message_id: 1, chat: { id: 5551, type: "private" }, from: { id: 5551, first_name: "A" }, text: "/login" } }, { "X-Telegram-Bot-Api-Secret-Token": "hook" });
  await new Promise((r) => setTimeout(r, 300)); assert.ok(told(5551).length > 0); assert.equal(told(ADM).length, 0);
});

test("the staff see one person's tests with their question types; nobody else does", async () => {
  const s = site({ Registrations: [seat("100001", "Ali", ""), seat("100002", "Ali", "", { Phone: "998901000011" }), seat("100003", "Vali", "", { Phone: "998901000011" })] });
  for (const [cn, t] of [["100001", "test-1"], ["100002", "test-2"], ["100003", "test-1"]])
    await s.call("POST", "/api/results/submit", { CandidateNumber: cn, TestID: t, AttemptID: "attempt-" + cn + "-abcdef", Listening: "6,5", Reading: "-", ListeningRaw: 1, Stage: "listening", Marks: { listening: [[1, "gap-fill", 1], [2, "mcq", 0]] } });
  assert.equal((await s.call("GET", "/api/admin/results/person?cn=100001")).status, 403);
  assert.equal((await s.call("GET", "/api/admin/results/person?cn=x", null, ADMIN)).status, 400);
  const r = (await s.call("GET", "/api/admin/results/person?cn=100001", null, ADMIN)).json.results;
  assert.deepEqual(r.map((x) => x.cn).sort(), ["100001", "100002"], "both numbers of Ali, not Vali on the same phone");
  assert.deepEqual(r[0].marks.listening, [[1, "gap-fill", 1], [2, "mcq", 0]]); assert.ok(!("attempt" in r[0]));
});
