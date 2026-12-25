// Accounts: the bot is the only way in, one-time keys, and who sees whose questions.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile, writeFile, mkdtemp } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url)), dir = await mkdtemp(path.join(tmpdir(), "mock-accounts-"));
await writeFile(path.join(dir, "worker.mjs"), await readFile(path.join(HERE, "..", "worker.js"), "utf8"));
for (const f of ["auth.js", "marking.js", "report.js", "backup.js"]) await writeFile(path.join(dir, f), await readFile(path.join(HERE, "..", f), "utf8"));
const mod = await import(pathToFileURL(path.join(dir, "worker.mjs")).href);
let sent = [];
globalThis.fetch = async (u, i) => { if (String(u).includes("api.telegram.org")) sent.push(JSON.parse(i.body)); return new Response('{"ok":true,"result":{}}', { status: 200, headers: { "Content-Type": "application/json" } }); };

const O = "https://app.test", HOOK = "h".repeat(20), ATTEMPT = "11111111-2222-4333-8444-555555555555";
const ALI = { id: 501, first_name: "Ali", last_name: "Valiyev", username: "ali" }, OLIM = { id: 502, first_name: "Olim" };
const REGS = [
  { CandidateNumber: "100001", Name: "Ali Valiyev", Phone: "998901111111", Session: "08:00 (est.)", Confirmed: true, TgChats: [501] },
  { CandidateNumber: "100003", Name: "Olim Karimov", Phone: "998902222222", Session: "08:00 (est.)", Confirmed: true, TgChats: [502] },
];
function site() {
  const kv = new Map(Object.entries({ TestCatalog: [{ id: "test-1", title: "Test 1" }], Registrations: REGS, "tg:501": { g: ["100001"] }, "tg:502": { g: ["100003"] } }).map(([k, v]) => [k, JSON.stringify(v)]));
  const MOCK_DB = {
    async get(k, t) { const r = kv.get(k) ?? null; return r !== null && t === "json" ? JSON.parse(r) : r; }, async put(k, v) { kv.set(k, String(v)); }, async delete(k) { kv.delete(k); },
    async list({ prefix = "" } = {}) { return { keys: [...kv.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; },
  };
  const db = new DatabaseSync(":memory:");
  const sql = { exec(q, ...a) { const st = db.prepare(q), rows = /^\s*SELECT/i.test(q) ? st.all(...a) : (st.run(...a), []); return { toArray: () => rows.map((r) => ({ ...r })) }; } };
  const accounts = new mod.Accounts({ storage: { sql } });
  const env = { BOT_TOKEN: "1:x", TELEGRAM_WEBHOOK_SECRET: HOOK, GAS_SECRET: "t", __docDelay: 0, MOCK_DB, ACCOUNTS: { idFromName: (n) => n, get: () => ({ fetch: (u, i) => accounts.fetch(new Request(u, i)) }) } };
  const jobs = [], ctx = { waitUntil(p) { jobs.push(p); }, passThroughOnException() {} };
  const call = async (method, p, body, headers = {}) => {
    const res = await mod.default.fetch(new Request(O + p, { method, headers: { "Content-Type": "application/json", Origin: O, ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) }), env, ctx);
    const text = await res.text();
    return { status: res.status, json: text.startsWith("{") ? JSON.parse(text) : text, cookie: (res.headers.get("Set-Cookie") || "").split(";")[0], raw: res.headers.get("Set-Cookie") || "" };
  };
  const say = async (from, text) => { sent = []; await call("POST", "/bot", { message: { message_id: 1, chat: { id: from.id, type: "private" }, from, text } }, { "X-Telegram-Bot-Api-Secret-Token": HOOK }); await Promise.all(jobs.splice(0)); return sent.filter((m) => m.text && m.chat_id === from.id); };
  const keyIn = (m) => /\/in#k=([A-Za-z0-9]{32})$/.exec(m.reply_markup.inline_keyboard[0][0].url)[1];
  const enter = (b, h) => call("POST", "/api/account/enter", b, h);
  const signIn = async (from) => { const id = (await call("POST", "/api/account/start", {})).json.id; return (await enter({ key: keyIn((await say(from, "/start " + id))[0]) })).cookie; };
  return { env, db, call, say, keyIn, enter, signIn };
}

test("the button in the bot signs in the browser that opens it, once", async () => {
  const s = site(), start = (await s.call("POST", "/api/account/start", { next: "/register" })).json;
  assert.match(start.link, /^https:\/\/t\.me\/ajmockbot\?start=w[A-Za-z0-9]{20}$/);
  assert.equal((await s.call("GET", "/api/account/wait?id=" + start.id)).json.stage, "open");
  const [m] = await s.say(ALI, "/start " + start.id), key = s.keyIn(m);
  assert.equal((await s.call("GET", "/api/account/wait?id=" + start.id)).json.stage, "asked");
  assert.equal((await s.call("GET", "/api/account/me")).status, 401);
  const r = await s.enter({ key });
  assert.equal(r.json.next, "/register"); assert.match(r.raw, /HttpOnly; SameSite=Lax; Max-Age=\d+; Secure/);
  assert.equal((await s.call("GET", "/api/account/wait?id=" + start.id)).json.stage, "done");
  assert.equal((await s.call("GET", "/api/account/info", null, { Cookie: r.cookie })).json.user.name, "Ali Valiyev");
  assert.equal((await s.enter({ key })).status, 404, "a key works once");
  assert.match((await s.say(ALI, "/start " + start.id))[0].text, /too old or was used/);
  // Nothing in the database opens an account by itself.
  const kept = JSON.stringify(["users", "sessions", "keys", "signins"].map((t) => s.db.prepare("SELECT * FROM " + t).all()));
  assert.ok(!kept.includes(key) && !kept.includes(r.cookie.slice(5)));
});

test("a typed code works on another device, and guessing is stopped", async () => {
  const s = site(), code = /<code>(\d{4} \d{4})<\/code>/.exec((await s.say(ALI, "/login"))[0].text)[1];
  assert.equal((await s.enter({ code })).status, 200);
  assert.equal((await s.enter({ code })).status, 404, "the code works once");
  const again = await s.say(ALI, "/login"), next = /<code>(\d{4} \d{4})<\/code>/.exec(again[0].text)[1];
  assert.equal((await s.enter({ key: s.keyIn(again[0]) })).status, 200);
  assert.equal((await s.enter({ code: next })).status, 404, "the key ends the code too");
  const ip = { "CF-Connecting-IP": "1.1.1.1" };
  for (let i = 0; i < 8; i++) assert.equal((await s.enter({ code: "0000000" + i }, ip)).status, 404);
  assert.equal((await s.enter({ code: "00000009" }, ip)).status, 429);
  assert.equal((await s.enter({ code: "00000009" }, { "CF-Connecting-IP": "2.2.2.2" })).status, 404, "others are not held up");
});

test("other sites cannot act for a signed-in person", async () => {
  const s = site(), Cookie = await s.signIn(ALI);
  for (const h of [{ Origin: "https://evil.test" }, { "Content-Type": "text/plain" }]) assert.equal((await s.call("POST", "/api/account/out", { all: true }, { Cookie, ...h })).status, 403);
  assert.equal((await s.call("GET", "/api/account/me", null, { Cookie })).status, 200);
});

test("each person sees the marks of their own questions only", async () => {
  const s = site(), marks = { listening: [[1, "gap-fill", 1], [2, "mcq", 0], [3, "mcq", 2], [3, "mcq", 1], [41, "mcq", 1], [4, "<b>", 1]], reading: "x" };
  const hand = (b) => s.call("POST", "/api/results/submit", { CandidateNumber: "100001", TestID: "test-1", AttemptID: ATTEMPT, Listening: "6,5", Reading: "-", ListeningRaw: 27, Stage: "listening", Marks: marks, ...b });
  assert.equal((await hand({})).status, 200);
  const Cookie = await s.signIn(ALI), me = (await s.call("GET", "/api/account/me", null, { Cookie })).json;
  assert.deepEqual(me.tests.map((t) => [t.cn, t.listening, t.marks]), [["100001", "6,5", { listening: [[1, "gap-fill", 1], [2, "mcq", 0], [3, "mcq", 2]] }]]);
  assert.equal(me.seats[0].cn, "100001");
  const other = (await s.call("GET", "/api/account/me", null, { Cookie: await s.signIn(OLIM) })).json;
  assert.deepEqual(other.tests, []); assert.ok(!JSON.stringify(other).includes("Valiyev"));
  // The results page shows the same marks to whoever holds the secret id of the test.
  const seen = (await s.call("POST", "/api/results/view", { attempt: ATTEMPT })).json;
  assert.equal(seen.results[0].marks.listening[0][2], 1); assert.ok(!("attempt" in seen.results[0]));
  // Somebody else's number with a known attempt changes nothing.
  await hand({ CandidateNumber: "100003", Marks: { listening: [[1, "gap-fill", 0]] } });
  assert.equal((await s.call("GET", "/api/account/me", null, { Cookie })).json.tests[0].marks.listening[0][2], 1);
  assert.ok(!(await s.call("POST", "/api/results/view", { attempt: ATTEMPT })).json.results[0].marks, "marks stay with the person they belong to");
  // Without the database the scores still arrive.
  delete s.env.ACCOUNTS; assert.equal((await hand({ TestID: "test-2" })).status, 200);
});

test("signing out ends the session, everywhere if asked", async () => {
  const s = site(), a = await s.signIn(ALI), b = await s.signIn(ALI), on = async (Cookie) => (await s.call("GET", "/api/account/me", null, { Cookie })).status;
  assert.equal((await s.call("GET", "/api/account/devices", null, { Cookie: a })).json.devices.filter((d) => d.here).length, 1);
  await s.call("POST", "/api/account/out", {}, { Cookie: a }); assert.equal(await on(a), 401); assert.equal(await on(b), 200);
  const c = await s.signIn(ALI); await s.call("POST", "/api/account/out", { all: true }, { Cookie: c }); assert.equal(await on(b), 401);
});

test("a seat booked on the website: confirmed at once when signed in, else the bot leads back", async () => {
  const s = site(), T = "k" + "a".repeat(20), rows = [...REGS, { CandidateNumber: "100009", Name: "Ali Valiyev", Phone: "998901111111", Session: "08:00 (est.)", Confirmed: false, PendingSince: new Date().toISOString(), LinkToken: T, Fresh: true }];
  await s.env.MOCK_DB.put("Registrations", JSON.stringify(rows));
  assert.equal((await s.call("POST", "/api/account/claim", { token: T })).status, 401);
  assert.equal((await s.call("POST", "/api/account/claim", { token: T }, { Cookie: await s.signIn(ALI) })).json.cn, "100009");
  await s.env.MOCK_DB.put("Registrations", JSON.stringify(rows));
  const said = await s.say(OLIM, "/start " + T), back = said.find((m) => m.reply_markup && m.reply_markup.inline_keyboard);
  assert.equal((await s.enter({ key: s.keyIn(back) })).json.next, "/register");
});

test("the landing page gets the date and free seats, and no names", async () => {
  const s = site(), r = (await s.call("GET", "/api/account/info")).json;
  assert.equal(r.user, null); assert.ok(!/Valiyev|Karimov|99890|10000/.test(JSON.stringify(r)));
});

// ---------------------------------------------------------------- Telegram's own window
import { createHmac as mac } from "node:crypto";
function launchData(user, token, at = Date.now()) {
  const p = new URLSearchParams({ auth_date: String(Math.floor(at / 1000)), query_id: "x", user: JSON.stringify(user) });
  const check = [...p].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => k + "=" + v).join("\n");
  p.set("hash", mac("sha256", mac("sha256", "WebAppData").update(token).digest()).update(check).digest("hex"));
  return p.toString();
}
test("Telegram's window opens the own page without signing in, and only the own page", async () => {
  const s = site(), token = s.env.BOT_TOKEN, me = (h) => s.call("GET", "/api/account/me", null, h);
  const ali = await me({ "X-Telegram-Init-Data": launchData(ALI, token) });
  assert.equal(ali.status, 200); assert.equal(ali.json.seats[0].cn, "100001");
  const olim = await me({ "X-Telegram-Init-Data": launchData(OLIM, token) });
  assert.equal(olim.status, 200); assert.ok(!JSON.stringify(olim.json).includes("Valiyev"));
  assert.equal((await me({ "X-Telegram-Init-Data": launchData(ALI, "another-bot") })).status, 401, "signed by another bot");
  assert.equal((await me({ "X-Telegram-Init-Data": launchData(OLIM, token).replace("502", "501") })).status, 401, "somebody else's number put in");
  assert.equal((await me({ "X-Telegram-Init-Data": launchData(ALI, token, Date.now() - 25 * 36e5) })).status, 401, "older than a day");
  // Bad launch data never falls back to whoever is signed in on this device.
  const Cookie = await s.signIn(ALI);
  assert.equal((await me({ Cookie, "X-Telegram-Init-Data": "nonsense" })).status, 401);
});
