// The bot, the registration app inside Telegram (/api/tg/*), result delivery and
// the admin's candidate tools. Same approach as qa.test.mjs: the real worker.js,
// a fake KV and a recorded network.  Run with:  node --test tests/*.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHmac } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { adminCookie } from "./signed-in.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ADMIN_HASH = "a".repeat(64);
const ADMIN_COOKIE = await adminCookie(ADMIN_HASH);
const ADMIN = 85075658;
const TOKEN = "unit-test-placeholder";
const HOOK_SECRET = createHmac("sha256", "mock-webhook").update(TOKEN).digest("hex").slice(0, 48);

const dir = await mkdtemp(path.join(tmpdir(), "mock-bot-"));
await writeFile(path.join(dir, "worker.mjs"), await readFile(path.join(HERE, "..", "worker.js"), "utf8"));
for (const f of ["auth.js", "marking.js", "report.js", "backup.js"]) await writeFile(path.join(dir, f), await readFile(path.join(HERE, "..", f), "utf8"));
const worker = (await import(pathToFileURL(path.join(dir, "worker.mjs")).href)).default;

// --- network: Telegram and the two Apps Scripts ---
let tg = [];
let gas = [];
let drive = {}; // candidate number -> [{id, name, created, html}]
let sheet = []; // rows of the teacher's Results sheet
let refuse = new Set(); // chats that blocked the bot
const jsonRes = (o) => new Response(JSON.stringify(o), { status: 200, headers: { "Content-Type": "application/json" } });
globalThis.fetch = async (url, init = {}) => {
  if (url.startsWith("https://api.telegram.org/")) {
    const method = url.split("/").pop();
    const isForm = init.body instanceof FormData;
    const body = isForm ? Object.fromEntries(init.body.entries()) : JSON.parse(init.body || "{}");
    tg.push({ method, body, upload: isForm });
    if (refuse.has(Number(body.chat_id))) return jsonRes({ ok: false, error_code: 403, description: "Forbidden: bot was blocked by the user" });
    return jsonRes({ ok: true, result: { message_id: tg.length, document: method === "sendDocument" ? { file_id: "TGFILE" } : undefined } });
  }
  const req = JSON.parse(init.body);
  gas.push(req);
  if (req.action === "search") return jsonRes({ ok: true, files: (drive[req.candidateNumber] || []).map(({ html, ...f }) => f) });
  if (req.action === "getFile") {
    const f = Object.values(drive).flat().find((x) => x.id === req.fileId);
    return jsonRes({ ok: true, name: f.name, html: f.html });
  }
  if (req.method === "GET" && req.sheet === "Results") return jsonRes(sheet);
  return jsonRes({ ok: true });
};
const textsTo = (chat) => tg.filter((c) => /^(sendMessage|editMessageText)$/.test(c.method) && Number(c.body.chat_id) === chat).map((c) => c.body.text);
const docsTo = (chat) => tg.filter((c) => c.method === "sendDocument" && Number(c.body.chat_id) === chat);
function reset() { tg = []; gas = []; }

function makeEnv(seed = {}) {
  drive = {}; sheet = []; refuse = new Set(); reset();
  const store = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
  const pending = [];
  return {
    BOT_TOKEN: TOKEN, ADMIN_PASSWORD_HASH: ADMIN_HASH, GAS_SECRET: "t", __docDelay: 0,
    MOCK_DB: {
      store, meta: new Map(),
      async get(k, type) { const raw = store.get(k); if (raw == null) return null; return type === "json" ? JSON.parse(raw) : raw; },
      async put(k, v, o) { store.set(k, String(v)); this.meta.set(k, o && o.metadata); },
      async delete(k) { store.delete(k); },
      async list({ prefix = "" } = {}) { return { keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name, metadata: this.meta.get(name) })), list_complete: true }; },
    },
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
  return { status: res.status, json, text };
}
const admin = (env, p, body) => call(env, body === undefined ? "GET" : "POST", "/api/admin/" + p, body, { Cookie: ADMIN_COOKIE });
const update = (env, u, headers = { "X-Telegram-Bot-Api-Secret-Token": HOOK_SECRET }) => { reset(); return call(env, "POST", "/bot", u, headers); };
const says = async (env, id, text, extra = {}) => { await update(env, { message: { message_id: 7, chat: { id, type: "private" }, from: { id, first_name: "T" }, text, ...extra } }); return textsTo(id).join("\n"); };
const presses = async (env, id, data) => { await update(env, { callback_query: { id: "q", from: { id, first_name: "T" }, data, message: { message_id: 3, chat: { id, type: "private" }, text: "x" } } }); return textsTo(id).join("\n"); };
const shares = (env, id, phone) => says(env, id, undefined, { contact: { phone_number: phone, user_id: id, first_name: "T" } });

// Telegram's signature over launch data (and over a shared contact).
function sign(fields, token = TOKEN) {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), ...fields });
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => k + "=" + v).join("\n");
  p.set("hash", createHmac("sha256", createHmac("sha256", "WebAppData").update(token).digest()).update(check).digest("hex"));
  return p.toString();
}
const launch = (id) => sign({ query_id: "x", user: JSON.stringify({ id, first_name: "Ali", last_name: "Valiyev" }) });
const mini = (env, id, p, body = {}) => { reset(); return call(env, "POST", "/api/tg/" + p, body, { "X-Telegram-Init-Data": launch(id) }); };
const contactOf = (id, phone) => sign({ contact: JSON.stringify({ phone_number: phone, user_id: id, first_name: "Ali" }) });

const SESSIONS = [
  { id: "main_0900", label: "09:00", mainSeats: 2, teachers: 1, speakingEnabled: true, speakingDuration: 15, mainDuration: 150, bufferMinutes: 10 },
  { id: "main_1400", label: "14:00", mainSeats: 5, teachers: 0, speakingEnabled: false, mainDuration: 150 },
];
const inDays = (n) => new Date(Date.now() + n * 864e5).toISOString();
const settings = (extra = {}) => ({ session_config: JSON.stringify(SESSIONS), test_date: inDays(5), ...extra });
const row = (cn, name, phone, extra = {}) => ({ CandidateNumber: cn, Name: name, Phone: "998" + phone, Session: "09:00 (est.)", MainTime: "09:00 (est.)", SpeakingTime: "12:00 (est.)", ExamType: "Main", Confirmed: true, LinkToken: "k" + "Z".repeat(14) + cn, Timestamp: "2026-01-01T00:00:00Z", ...extra });
const score = (cn, extra = {}) => ({ CandidateNumber: cn, Name: "Ali", Listening: "7,0", Reading: "7,5", Writing: "6,5", Speaking: "7,0", Overall: "7,0", TestID: "test-1", Timestamp: new Date().toISOString(), ...extra });
const regs = (env) => env.MOCK_DB.get("Registrations", "json");
const good = { name: "Ali Valiyev", phone: "+998 90 123 45 67", school: "other", sessionId: "main_0900", speak: "12:00" };

// ===========================================================================
// Webhook
// ===========================================================================
test("an unsigned update renews the webhook once and is not processed", async () => {
  const env = makeEnv({ Settings: settings() });
  const forged = { message: { message_id: 1, chat: { id: 5 }, from: { id: 5 }, contact: { phone_number: "998901234567", user_id: 5 } } };
  const first = await update(env, forged, {});
  assert.equal(first.status, 503, "Telegram sends the same update again, signed");
  const hook = tg.find((c) => c.method === "setWebhook");
  assert.equal(hook.body.url, "https://app.test/bot");
  assert.equal(hook.body.secret_token, HOOK_SECRET);
  assert.ok(tg.some((c) => c.method === "setChatMenuButton" && c.body.menu_button.web_app.url === "https://app.test/mini"));
  const second = await update(env, forged, {});
  assert.equal(second.status, 403);
  assert.equal(tg.length, 0);
  assert.equal(env.MOCK_DB.store.has("tg:5"), false, "a forged contact proves nothing");
});

test("the bot stays silent in groups", async () => {
  const env = makeEnv({ Settings: settings() });
  await update(env, { message: { message_id: 1, chat: { id: -100, type: "supergroup" }, from: { id: 5 }, text: "/results" } });
  assert.equal(tg.filter((c) => c.method === "sendMessage").length, 0);
});

// ===========================================================================
// Who may see results
// ===========================================================================
test("the first chat on a new website registration sees its results without confirming the number", async () => {
  const env = makeEnv({ Settings: settings(), Registrations: [] });
  const res = await call(env, "POST", "/api?sheet=Registrations", { data: { Name: "Ali V", Phone: "998901234567", Session: "09:00 (est.)", SpeakingTime: "12:00 (est.)", MainTime: "09:00 (est.)" } }, { Cookie: ADMIN_COOKIE });
  assert.match(await says(env, 11, "/start " + res.json.linkToken), /confirmed/i);
  env.MOCK_DB.store.set("Results", JSON.stringify([score(res.json.candidateNumber)]));
  assert.match(await says(env, 11, "My results"), /7,5/);
});

test("repeating somebody's registration on the website does not open their results", async () => {
  const env = makeEnv({ Settings: settings(), Registrations: [row("111111", "Ali V", "901234567", { TgChats: [11] })], Results: [score("111111")] });
  const res = await call(env, "POST", "/api?sheet=Registrations", { data: { Name: "Ali V", Phone: "998901234567", Session: "09:00 (est.)", SpeakingTime: "12:15 (est.)", MainTime: "09:00 (est.)" } }, { Cookie: ADMIN_COOKIE });
  assert.match(textsTo(11).join(), /changed on the website/, "the linked chat is told");
  await says(env, 66, "/start " + res.json.linkToken);
  assert.match(textsTo(11).join(), /Another Telegram account/);
  for (const t of ["/results", "111111", "My results"]) assert.doesNotMatch(await says(env, 66, t), /7,5/);
  assert.doesNotMatch(await presses(env, 66, "res:111111"), /7,5/);
  assert.equal((await mini(env, 66, "state")).json.results.length, 0);
  assert.equal((await mini(env, 66, "document", { cn: "111111" })).status, 403);
});

test("the client cannot mark its own registration as fresh, linked or confirmed", async () => {
  const env = makeEnv({ Settings: settings(), Registrations: [] });
  await call(env, "POST", "/api?sheet=Registrations", { data: { Name: "Ali V", Phone: "998901234567", Session: "14:00 (est.)", TgChats: [66], Confirmed: true, CandidateNumber: "111111" } }, { Cookie: ADMIN_COOKIE });
  const r = (await regs(env))[0];
  assert.equal(r.TgChats, undefined);
  assert.equal(r.Confirmed, false);
  assert.notEqual(r.CandidateNumber, "111111");
});

// ===========================================================================
// Result delivery
// ===========================================================================
test("scores come first, the document is taken from Drive once and then from Telegram's copy", async () => {
  const env = makeEnv({ Settings: settings(), Registrations: [row("111111", "Ali V", "901234567")], Results: [score("111111")] });
  drive["111111"] = [{ id: "d1", name: "old.html", created: "2026-01-01", html: "<p>1</p>" }, { id: "d2", name: "new.html", created: "2026-02-01", html: "<p>2</p>" }];
  await shares(env, 11, "998901234567");
  const firstScore = tg.findIndex((c) => /7,5/.test(c.body.text || ""));
  assert.ok(firstScore >= 0 && firstScore < tg.findIndex((c) => c.method === "sendDocument"));
  assert.equal(docsTo(11).length, 1);
  assert.equal(await docsTo(11)[0].body.document.text(), "<p>2</p>", "the newest file");
  assert.equal(gas.filter((g) => g.action).length, 2);

  await says(env, 11, "/results");
  assert.equal(docsTo(11)[0].body.document, "TGFILE");
  assert.equal(gas.filter((g) => g.action).length, 0, "Drive is not asked again");

  // Ten minutes later a newer document is noticed and sent as well.
  const c = JSON.parse(env.MOCK_DB.store.get("doc:111111"));
  env.MOCK_DB.store.set("doc:111111", JSON.stringify({ ...c, at: Date.now() - 11 * 60000 }));
  drive["111111"].push({ id: "d3", name: "newer.html", created: "2026-03-01", html: "<p>3</p>" });
  await says(env, 11, "/results");
  assert.deepEqual(docsTo(11).map((d) => d.upload), [false, true]);
  assert.match(docsTo(11)[1].body.caption, /Updated/);
});

test("a submitted test prepares the document before anyone asks", async () => {
  const env = makeEnv({ Settings: settings(), Registrations: [row("111111", "Ali V", "901234567")] });
  drive["111111"] = [{ id: "d1", name: "r.html", created: "2026-01-01", html: "<p>1</p>" }];
  await call(env, "POST", "/api/results/submit", { CandidateNumber: "111111", Listening: "7", Reading: "7", TestID: "test-1" });
  assert.equal(env.MOCK_DB.store.get("dochtml:111111"), "<p>1</p>");
  await shares(env, 11, "998901234567");
  assert.equal(docsTo(11).length, 1);
  assert.equal(gas.filter((g) => g.action).length, 0);
  assert.equal(env.MOCK_DB.store.has("dochtml:111111"), false, "our copy is dropped once Telegram has one");
});

test("marks the teacher has just typed replace the scores shown", async () => {
  const env = makeEnv({ Settings: settings(), Registrations: [row("111111", "Ali V", "901234567")], Results: [score("111111", { Writing: "-", Speaking: "-", Overall: "-" })] });
  sheet = [score("111111", { Writing: "8,5" })];
  await shares(env, 11, "998901234567");
  const edit = tg.find((c) => c.method === "editMessageText");
  assert.match(edit.body.text, /8,5/);
});

test("sending results: only new ones, only to proven chats, others are asked to confirm", async () => {
  const env = makeEnv({
    Settings: settings(),
    Registrations: [row("111111", "Ali V", "901234567"), row("222222", "Bob B", "902345678", { TgChats: [22] }), row("333333", "Cy C", "903456789")],
    Results: [score("111111"), score("222222", { Overall: "6,0" }), score("333333")],
  });
  await shares(env, 11, "998901234567");
  reset();
  const r = await admin(env, "send-results-notifications", {});
  assert.equal(r.json.sentCount, 1);
  assert.equal(r.json.asked, 1);
  assert.deepEqual(r.json.noTelegram.map((x) => x.cn), ["333333"]);
  assert.match(textsTo(11).join(), /7,5/);
  assert.doesNotMatch(textsTo(22).join(), /\d,\d/, "no scores to an unproven chat");
  reset();
  assert.equal((await admin(env, "send-results-notifications", {})).json.sentCount, 0, "nothing twice");
  assert.equal(textsTo(11).length + textsTo(22).length, 0);
  assert.equal((await admin(env, "send-results-notifications", { all: true, since: Date.now() + 1 })).json.sentCount, 1, "unless asked for");
});

test("a blocked chat does not hold up the sending of results", async () => {
  const env = makeEnv({ Settings: settings(), Registrations: [row("111111", "Ali V", "901234567")], Results: [score("111111")], "tg:11": { p: "901234567", g: [] } });
  refuse.add(11);
  const r = await admin(env, "send-results-notifications", {});
  assert.equal(r.json.failed, 1);
  assert.equal(r.json.remaining, 0);
  refuse.clear();
  const told = JSON.parse(env.MOCK_DB.store.get("ResultsNotified"));
  for (const k in told) told[k].f -= 11 * 60000;
  env.MOCK_DB.store.set("ResultsNotified", JSON.stringify(told));
  assert.equal((await admin(env, "send-results-notifications", {})).json.sentCount, 1, "tried again later");
});

// ===========================================================================
// Registration inside Telegram
// ===========================================================================
test("the app answers only with Telegram's signature", async () => {
  const env = makeEnv({ Settings: settings() });
  const user = JSON.stringify({ id: 11 });
  const old = sign({ user, auth_date: String(Math.floor(Date.now() / 1000) - 2 * 86400) });
  for (const data of ["", "user=" + user, sign({ user }, "other-token"), launch(11).replace("11", "12"), old]) {
    assert.equal((await call(env, "POST", "/api/tg/state", {}, { "X-Telegram-Init-Data": data })).status, 401);
  }
  const ok = await mini(env, 11, "state");
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json.sessions.map((s) => [s.label, s.left, s.speaking, s.slots.length > 0]), [["09:00", 2, true, true], ["14:00", 5, false, false]]);
  assert.ok(ok.json.sessions[0].slots.every((x) => x.t < "08:46" || x.t >= "11:40"), "never during the main test");
});

test("a booking made in Telegram is confirmed at once and opens its own results", async () => {
  const env = makeEnv({ Settings: settings(), Registrations: [] });
  const r = await mini(env, 11, "register", good);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.state.mine[0].cn, r.json.cn);
  assert.equal(r.json.state.mine[0].speak, "12:00");
  assert.equal(r.json.state.sessions[0].left, 1);
  const saved = (await regs(env))[0];
  assert.equal(saved.Confirmed, true);
  assert.equal(saved.Phone, "998901234567");
  assert.match(textsTo(11).join(), new RegExp(r.json.cn));
  const mirror = gas.filter((g) => g.method === "REPLACE").pop().body.headers;
  assert.ok(!mirror.includes("TgChats") && !mirror.includes("Fresh"));
  env.MOCK_DB.store.set("Results", JSON.stringify([score(r.json.cn)]));
  assert.equal((await mini(env, 11, "state")).json.results[0].overall, "7,0");
});

test("somebody who already has a seat sees it on /start and Register; others are offered one", async () => {
  const env = makeEnv({ Settings: settings(), Registrations: [row("111111", "Ali V", "901234567", { TgChats: [11] })] });
  const start = await says(env, 11, "/start");
  assert.match(start, /Your registration/);
  assert.match(start, /111111/);
  assert.doesNotMatch(start, /Mock test registration/);
  assert.match(await says(env, 11, "📝 Register"), /already have a seat[\s\S]*111111/);
  const stranger = await says(env, 66, "/start");
  assert.match(stranger, /Mock test registration/);
  assert.doesNotMatch(stranger, /111111|Your registration/);
});

test("the app refuses bad names, phones, times and full seats, and books nothing", async () => {
  const env = makeEnv({ Settings: settings(), Registrations: [row("222222", "Bob B", "902345678")] });
  const tryIt = async (o) => (await mini(env, 11, "register", { ...good, ...o })).json.error;
  assert.equal(await tryIt({ name: "Али" }), "NAME");
  assert.equal(await tryIt({ phone: "12345" }), "PHONE");
  assert.equal(await tryIt({ phone: "" }), "PHONE");
  assert.equal(await tryIt({ sessionId: "nope" }), "SESSION_NOT_FOUND");
  assert.equal(await tryIt({ speak: "10:00" }), "SPEAKING_NEEDED");
  assert.equal(await tryIt({ speak: "12:07" }), "SPEAKING_NEEDED");
  assert.equal(await tryIt({}), "SPEAKING_SLOT_FULL");
  assert.equal(await tryIt({ name: "bob b", phone: "902345678", speak: "12:15" }), "TAKEN_BY_OTHER_CHAT");
  assert.equal((await regs(env)).length, 1);
  assert.equal(await tryIt({ speak: "12:15" }), undefined);
  assert.equal(await tryIt({ speak: "12:30" }), "ALREADY_YOURS");
  assert.equal(await tryIt({ name: "Third One", phone: "903456789", speak: "12:30" }), "SESSION_FULL");
});

test("two people taking the last speaking time together: one is told it is full", async () => {
  const env = makeEnv({ Settings: settings(), Registrations: [] });
  const realGet = env.MOCK_DB.get.bind(env.MOCK_DB);
  let sneaked = false;
  const realPut = env.MOCK_DB.put.bind(env.MOCK_DB);
  env.MOCK_DB.put = async (k, v, o) => {
    if (k === "Registrations" && !sneaked) {
      sneaked = true;
      v = JSON.stringify([row("222222", "Bob B", "902345678")].concat(JSON.parse(v)));
    }
    return realPut(k, v, o);
  };
  const r = await mini(env, 11, "register", good);
  assert.equal(r.json.error, "SPEAKING_SLOT_FULL");
  assert.deepEqual((await realGet("Registrations", "json")).map((x) => x.CandidateNumber), ["222222"]);
});

test("changing the time and cancelling work only for one's own registration", async () => {
  const env = makeEnv({ Settings: settings(), Registrations: [row("222222", "Bob B", "902345678")] });
  const cn = (await mini(env, 11, "register", { ...good, speak: "12:15" })).json.cn;
  assert.equal((await mini(env, 11, "register", { cn: "222222", sessionId: "main_0900", speak: "13:00" })).json.error, "NOT_FOUND");
  assert.equal((await mini(env, 11, "cancel", { cn: "222222" })).status, 404);
  const moved = await mini(env, 11, "register", { cn, sessionId: "main_0900", speak: "08:00" });
  assert.equal(moved.json.cn, cn, "the candidate number stays");
  assert.equal(moved.json.state.mine[0].speak, "08:00");
  assert.equal((await regs(env)).find((r) => r.CandidateNumber === cn).ExamType, "Speaking");
  const lr = await mini(env, 11, "register", { cn, sessionId: "main_1400" });
  assert.equal(lr.json.state.mine[0].speak, "", "a session without speaking drops the old time");
  const c = await mini(env, 11, "cancel", { cn });
  assert.equal(c.json.state.mine.length, 0);
  assert.match(textsTo(ADMIN).join(), /cancelled/i);
  assert.equal((await regs(env)).length, 1);
});

test("the shared number is accepted only with Telegram's signature and only one's own", async () => {
  const env = makeEnv({ Settings: settings(), Registrations: [row("222222", "Bob B", "902345678")], Results: [score("222222")] });
  assert.equal((await mini(env, 11, "phone", { contact: "contact=" + encodeURIComponent(JSON.stringify({ phone_number: "998902345678", user_id: 11 })) })).status, 400);
  assert.equal((await mini(env, 11, "phone", { contact: contactOf(12, "998902345678") })).status, 400);
  const ok = await mini(env, 11, "phone", { contact: contactOf(11, "998902345678") });
  assert.equal(ok.json.phone, "+998 90 234 56 78");
  assert.equal(ok.json.mine.length, 1);
  assert.equal(ok.json.results.length, 1);
});

test("past the deadline nobody books, on the website or in Telegram; the admin still can", async () => {
  const env = makeEnv({ Settings: settings({ deadline: inDays(-1) }), Registrations: [] });
  assert.equal((await mini(env, 11, "register", good)).json.error, "CLOSED");
  const web = { data: { Name: "Ali V", Phone: "998901234567", Session: "14:00 (est.)" } };
  assert.equal((await call(env, "POST", "/api?sheet=Registrations", web)).status, 403);
  assert.equal((await call(env, "POST", "/api?sheet=Registrations", web, { Cookie: ADMIN_COOKIE })).status, 201);
});

test("regular mode books without sessions", async () => {
  const env = makeEnv({ Settings: settings({ registration_mode: "regular", test_date: "", regular_arrival_at: inDays(3) }), Registrations: [] });
  const r = await mini(env, 11, "register", { name: "Ali V", phone: "901234567" });
  assert.equal(r.status, 200, r.text);
  assert.match(r.json.state.mine[0].session, /^Regular @ \d\d:\d\d$/);
});

// ===========================================================================
// Reminders
// ===========================================================================
test("a reminder says when the test really is and skips seats that are only held", async () => {
  const Rows = [row("111111", "Ali V", "901234567", { TgChats: [11] }), row("222222", "Bob B", "902345678", { TgChats: [22], Confirmed: false, PendingSince: new Date().toISOString() }),
    row("333333", "Cy C", "903456789"), row("444444", "Di D", "904567890", { TgChats: [44], Session: "14:00 (est.)", SpeakingTime: "", MainTime: "", ExamType: "" })];
  for (const [days, word] of [[0, "TODAY"], [1, "TOMORROW"], [3, "in 3 days"]]) {
    for (const saved of [undefined, "Hi {name}, the test is TOMORROW."]) {
      const env = makeEnv({ Settings: settings({ test_date: inDays(days), ...(saved ? { bot_text_reminder_header_template: saved } : {}) }), Registrations: Rows });
      const r = await admin(env, "reminders", {});
      assert.equal(r.json.sent, 2);
      assert.equal(r.json.pending, 1);
      assert.match(r.json.unlinkedNames[0], /Cy C/);
      assert.ok(textsTo(11)[0].includes(word), word + " / " + textsTo(11)[0]);
      if (word !== "TOMORROW") assert.doesNotMatch(textsTo(11)[0], /tomorrow/i);
      assert.equal(textsTo(22).length, 0);
      assert.match(textsTo(44)[0], /no speaking test/);
      assert.doesNotMatch(textsTo(44)[0], /NaN|slot is at/);
    }
  }
});

test("candidates answer a reminder; the seat of someone who can't come is freed after a second question", async () => {
  const env = makeEnv({ Settings: settings(), Registrations: [row("111111", "Ali V", "901234567", { TgChats: [11] })] });
  await presses(env, 11, "at:111111");
  assert.equal((await admin(env, "roster")).json.rows[0].attending, "yes");
  await presses(env, 22, "cy:111111");
  assert.equal((await regs(env)).length, 1, "not by a stranger");
  await presses(env, 11, "cx:111111");
  assert.equal((await regs(env)).length, 1, "asks first");
  await presses(env, 11, "cy:111111");
  assert.equal((await regs(env)).length, 0);
});

test("a reminder preview reaches admins only", async () => {
  const env = makeEnv({ Settings: settings({ admin_chat_ids: "[77]" }), Registrations: [row("111111", "Ali V", "901234567", { TgChats: [11] })] });
  await admin(env, "reminders", { preview: true });
  assert.equal(textsTo(11).length, 0);
  assert.equal(textsTo(77).length, 1);
  assert.equal(textsTo(ADMIN).length, 1);
});

// ===========================================================================
// Admin tools
// ===========================================================================
test("the roster shows who is on Telegram and which numbers need checking", async () => {
  const env = makeEnv({ Settings: settings(), Registrations: [row("111111", "Ali V", "901234567"), row("222222", "Bob B", "111111111", { TgChats: [22] }), row("333333", "Cy C", "123456789"), row("444444", "Al V", "901234567")] });
  await shares(env, 11, "998901234567");
  const r = (await admin(env, "roster")).json.rows;
  assert.deepEqual(r.map((x) => x.telegram), ["verified", "linked", "none", "verified"]);
  assert.deepEqual(r.map((x) => !!x.phoneIssue), [false, true, true, false]);
  assert.deepEqual(r.map((x) => x.sharedPhone), [true, false, false, true]);
  assert.equal((await call(env, "GET", "/api/admin/roster")).status, 403);
});

test("actions on one candidate", async () => {
  const env = makeEnv({ Settings: settings(), Registrations: [row("111111", "Ali V", "901234567", { TgChats: [11], Confirmed: false, PendingSince: new Date().toISOString() }), row("222222", "Bob B", "902345678")] });
  const act = (action, cn, extra) => { reset(); return admin(env, "candidate", { action, cn, ...extra }); };
  assert.equal((await act("message", "222222", { text: "hi" })).status, 409, "not on Telegram");
  await act("message", "111111", { text: "Come at <8>" });
  assert.match(textsTo(11)[0], /Come at &lt;8&gt;/);
  await act("confirm", "111111");
  await act("update", "111111", { name: "Ali Valiyev", phone: "90 765 43 21" });
  const r = (await regs(env))[0];
  assert.deepEqual([r.Confirmed, r.Name, r.Phone], [true, "Ali Valiyev", "998907654321"]);
  assert.equal((await act("update", "111111", { phone: "123" })).status, 400);
  assert.equal((await act("remind", "111111")).json.sent, 1);
  assert.equal((await act("send-result", "111111")).status, 409, "results need proof first");
  await act("cancel", "111111");
  assert.deepEqual((await regs(env)).map((x) => x.CandidateNumber), ["222222"]);
});

test("a broadcast to everyone reaches every linked chat once", async () => {
  const env = makeEnv({ Settings: settings(), Registrations: [row("111111", "Ali V", "901234567", { TgChats: [11, 12] }), row("222222", "Bob B", "902345678")], TelegramUsers: { 901234567: [11, 12], 902345678: 22 } });
  const r = await admin(env, "broadcast", { text: "hello", audience: "all_linked" });
  assert.equal(r.json.recipients, 3);
  for (const c of [11, 12, 22]) assert.equal(textsTo(c).length, 1);
  assert.equal((await admin(env, "broadcast-preview-count?audience=" + encodeURIComponent(JSON.stringify({ status: "pending" })))).json.count, 0);
});

test("a question reaches the admins and the answer goes back", async () => {
  const env = makeEnv({ Settings: settings({ admin_chat_ids: "[77]" }), Registrations: [] });
  await says(env, 11, "Where do I park?");
  const btn = tg.find((c) => c.method === "sendMessage").body.reply_markup.inline_keyboard[0][0].callback_data;
  await presses(env, 11, btn);
  const note = textsTo(77)[0];
  assert.match(note, /#u11$/);
  await says(env, 66, "fake", { reply_to_message: { text: note } });
  assert.equal(tg.some((c) => c.method === "copyMessage"), false, "only an admin's reply is passed on");
  await says(env, 77, "Behind the school", { reply_to_message: { text: note } });
  assert.ok(tg.some((c) => c.method === "copyMessage" && c.body.chat_id === 11));
});

test("admin commands in the bot are for admins", async () => {
  const env = makeEnv({ Settings: settings({ admin_chat_ids: "[77]" }), Registrations: [row("111111", "Ali V", "901234567")] });
  for (const t of ["/admin", "/stats", "/send_now", "/find ali"]) assert.match(await says(env, 66, t), /admins only/);
  assert.doesNotMatch(await presses(env, 66, "ad:roster"), /Ali/);
  assert.match(await says(env, 77, "/find ali"), /\+998 90 123 45 67/);
  assert.match(await presses(env, 77, "ad:roster"), /Ali V/);
  assert.match(await says(env, 77, "/stats"), /Registrations: 1/);
});

test("the public settings no longer show the admin's internals", async () => {
  const env = makeEnv({ Settings: settings({ admin_chat_ids: "[77]", broadcast_preview_recipients: "[]", cron_last_error: "x", deadline: inDays(1) }) });
  const pub = (await call(env, "GET", "/api?sheet=Settings")).json.map((x) => x.Key).sort();
  assert.deepEqual(pub, ["deadline", "session_config", "test_date"]);
  assert.deepEqual((await call(env, "GET", "/api/search?sheet=Settings&Key=admin_chat_ids")).json, []);
  assert.equal((await call(env, "GET", "/api?sheet=Settings", undefined, { Cookie: ADMIN_COOKIE })).json.length, 6);
});

test("a speaking time is changed only with the number and the phone together", async () => {
  const env = makeEnv({ Settings: settings(), Registrations: [row("111111", "Ali V", "901234567")] });
  const change = (o) => call(env, "POST", "/api/change-speaking-slot", { data: { NewSpeakingTime: "13:00", ...o } });
  assert.equal((await change({ CandidateNumber: "111111" })).status, 404);
  assert.equal((await change({ Phone: "901234567" })).status, 404);
  assert.equal((await change({ CandidateNumber: "111111", Phone: "901234567" })).status, 200);
});
