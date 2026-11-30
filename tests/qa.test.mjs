// QA suite for the registration Worker.
//
// There is no test framework in this repo, so this uses node:test and runs the
// real worker.js in-process: a fake KV binding, a stub for outbound fetch (so
// Google Apps Script and Telegram never hit the network), and real Request /
// Response objects. Run with:  node --test tests/
//
// Determinism: no sleeps, no shared state between tests (each test builds its
// own KV), and outbound calls are recorded instead of sent.

import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ADMIN_HASH = "4e00966f7d1e666e33b9f63bfad60646e023890a664d10a2e9df11331c46d976";
const ADMIN_TELEGRAM_ID = 85075658;
const TEST_BOT_TOKEN = "unit-test-placeholder";

// worker.js is a module with no package.json "type": "module", so a copy is
// loaded as .mjs instead of touching the project manifest.
async function loadWorker() {
  const src = await readFile(path.join(HERE, "..", "worker.js"), "utf8");
  const dir = await mkdtemp(path.join(tmpdir(), "mock-qa-"));
  const file = path.join(dir, "worker.mjs");
  await writeFile(file, src);
  const mod = await import(pathToFileURL(file).href);
  return mod.default;
}

const worker = await loadWorker();

// --- outbound network stub -------------------------------------------------
let outbound = [];
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input.url;
  const body = typeof init.body === "string" ? init.body : null;
  outbound.push({ url, body });
  if (url.startsWith("https://api.telegram.org/")) {
    return new Response(JSON.stringify({ ok: true, result: { message_id: outbound.length } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (url.includes("script.google.com")) {
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  throw new Error("Unexpected outbound network call: " + url);
};

function telegramCalls() {
  return outbound
    .filter((c) => c.url.startsWith("https://api.telegram.org/"))
    .map((c) => {
      const method = c.url.split("/").pop();
      let payload = {};
      try { payload = c.body ? JSON.parse(c.body) : {}; } catch (e) {}
      return { method, payload };
    });
}
function messagesTo(chatId) {
  return telegramCalls()
    .filter((c) => c.method === "sendMessage" && Number(c.payload.chat_id) === Number(chatId))
    .map((c) => String(c.payload.text || ""));
}

// --- fake KV binding -------------------------------------------------------
function fakeKV(seed = {}) {
  const store = new Map();
  for (const [k, v] of Object.entries(seed)) {
    store.set(k, typeof v === "string" ? v : JSON.stringify(v));
  }
  return {
    store,
    async get(key, type) {
      const raw = store.get(key);
      if (raw === undefined || raw === null) return null;
      if (type === "json") return JSON.parse(raw);
      return raw;
    },
    async put(key, value) { store.set(key, String(value)); },
    async delete(key) { store.delete(key); },
    async list({ prefix = "" } = {}) {
      const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name }));
      return { keys, list_complete: true };
    },
  };
}

function makeEnv(seed = {}) {
  // Work handed to ctx.waitUntil (bot replies, cron jobs, sheet sync) is
  // collected so a test can await it; nothing is fired and forgotten.
  const pending = [];
  const kv = fakeKV(seed);
  const ctx = {
    waitUntil(p) {
      if (p && typeof p.then === "function") pending.push(Promise.resolve(p).catch(() => {}));
    },
    passThroughOnException() {},
  };
  return {
    MOCK_DB: kv,
    BOT_TOKEN: TEST_BOT_TOKEN,
    __pending: pending,
    __ctx: ctx,
    async drain() {
      while (pending.length) await Promise.all(pending.splice(0));
    },
  };
}

async function call(env, { method = "GET", path: p = "/api", query = "", body, headers = {} }) {
  const url = "https://app.test" + p + (query ? "?" + query : "");
  const init = { method, headers: { "Content-Type": "application/json", ...headers } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await worker.fetch(new Request(url, init), env, env.__ctx);
  const text = await res.text();
  await env.drain();
  let json = null;
  try { json = JSON.parse(text); } catch (e) {}
  return { status: res.status, json, text };
}

const SESSION_CONFIG = [
  {
    label: "06:00",
    mainSeats: 10,
    teachers: 1,
    speakingEnabled: true,
    speakingDuration: 15,
    mainDuration: 150,
    bufferMinutes: 10,
  },
];

function settingsSeed(extra = {}) {
  return {
    session_config: JSON.stringify(SESSION_CONFIG),
    test_date: "",
    ...extra,
  };
}

let phoneSeq = 900000000;
function nextPhone() {
  phoneSeq += 1;
  return "0" + String(phoneSeq);
}

function candidate({ name = "Alice A", phone = nextPhone(), session = "06:00", speak = "12:00" } = {}) {
  return {
    Name: name,
    Phone: phone,
    School: "Test School",
    Session: session,
    ExamType: speak ? "Speaking" : "Main",
    SpeakingTime: speak ? speak + " (est.)" : "",
    MainTime: session + " (est.)",
    Timestamp: "2026-01-01T00:00:00.000Z",
  };
}

function reset() { outbound = []; }

// ===========================================================================
// Security / access control
// ===========================================================================
test("roster read requires the admin hash", async () => {
  const env = makeEnv({ Settings: settingsSeed(), Registrations: [] });
  reset();
  assert.equal((await call(env, { query: "sheet=Registrations" })).status, 403);
  const ok = await call(env, { query: "sheet=Registrations", headers: { "X-Admin-Hash": ADMIN_HASH } });
  assert.equal(ok.status, 200);
});

test("results read requires the admin hash", async () => {
  const env = makeEnv({ Settings: settingsSeed(), Results: [{ CandidateNumber: "111111", Overall: "7.0" }] });
  reset();
  assert.equal((await call(env, { query: "sheet=Results" })).status, 403);
  assert.equal((await call(env, { query: "sheet=Results", headers: { "X-Admin-Hash": ADMIN_HASH } })).status, 200);
});

test("settings cannot be written without the admin hash", async () => {
  const env = makeEnv({ Settings: settingsSeed() });
  reset();
  const bad = await call(env, { method: "POST", query: "sheet=Settings", body: { data: { Key: "test_date", Value: "x" } } });
  assert.equal(bad.status, 403);
  const good = await call(env, {
    method: "POST", query: "sheet=Settings", headers: { "X-Admin-Hash": ADMIN_HASH },
    body: { data: { Key: "test_date", Value: "2026-05-01" } },
  });
  assert.equal(good.status, 200);
});

test("phone-scoped search is refused when no phone filter is supplied", async () => {
  const env = makeEnv({
    Settings: settingsSeed(),
    Registrations: [candidate({ phone: "901111111" })],
  });
  reset();
  assert.equal((await call(env, { path: "/api/search", query: "sheet=Registrations" })).status, 403);
  const scoped = await call(env, { path: "/api/search", query: "sheet=Registrations&Phone=901111111" });
  assert.equal(scoped.status, 200);
  assert.equal(scoped.json.length, 1);
  assert.equal(scoped.json[0].Phone, "901111111");
});

test("admin endpoints require the admin hash", async () => {
  const env = makeEnv({ Settings: settingsSeed() });
  for (const p of ["/api/admin/bot-stats", "/api/admin/payment-reminder", "/api/admin/broadcast-preview-recipients"]) {
    reset();
    assert.equal((await call(env, { path: p })).status, 403, p + " must be gated");
    assert.equal((await call(env, { path: p, headers: { "X-Admin-Hash": ADMIN_HASH } })).status, 200, p + " with hash");
  }
});

test("unknown sheet paths are rejected", async () => {
  const env = makeEnv({ Settings: settingsSeed() });
  reset();
  const res = await call(env, { path: "/api/nope", query: "sheet=Registrations" });
  assert.ok(res.status === 400 || res.status === 404, "got " + res.status);
});

test("PATCH on a registration requires proof of identity", async () => {
  const env = makeEnv({
    Settings: settingsSeed(),
    Registrations: [candidate({ name: "Alice A", phone: "901222222" })],
  });
  reset();
  const res = await call(env, {
    method: "PATCH", path: "/api/Phone/901222222", query: "sheet=Registrations",
    body: { data: { SpeakingTime: "13:00 (est.)" } },
  });
  assert.equal(res.status, 403, "an anonymous PATCH must not rewrite a registration");
  const rows = await env.MOCK_DB.get("Registrations", "json");
  assert.ok(!String(rows[0].SpeakingTime).startsWith("13:00"));
});

test("PATCH cannot rewrite identity fields unless the caller is admin", async () => {
  const env = makeEnv({
    Settings: settingsSeed(),
    Registrations: [candidate({ name: "Alice A", phone: "901333333" })],
  });
  reset();
  const res = await call(env, {
    method: "PATCH", path: "/api/Phone/901333333", query: "sheet=Registrations",
    headers: { "X-Candidate-Name": "Alice A" },
    body: { data: { SpeakingTime: "13:00 (est.)", CandidateNumber: "999999", Confirmed: true, Phone: "909999999" } },
  });
  assert.equal(res.status, 200);
  const rows = await env.MOCK_DB.get("Registrations", "json");
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].CandidateNumber, "999999", "candidate id must not be overwritten by a candidate");
  assert.equal(Boolean(rows[0].Confirmed), false, "confirmation is server-controlled");
  assert.equal(rows[0].Phone, "901333333", "phone must not be overwritten by a candidate");
  assert.equal(rows[0].SpeakingTime, "13:00 (est.)", "the intended field still updates");
  assert.equal(rows[0].speakingtime, "13:00 (est.)", "the lowercase mirror the sheet sync reads stays in step");
});

test("DELETE requires the exact candidate name", async () => {
  const env = makeEnv({
    Settings: settingsSeed(),
    Registrations: [candidate({ name: "Alice A", phone: "901444444" })],
  });
  reset();
  const noName = await call(env, { method: "DELETE", path: "/api/Phone/901444444", query: "sheet=Registrations" });
  assert.equal(noName.status, 403);
  const wrongName = await call(env, {
    method: "DELETE", path: "/api/Phone/901444444", query: "sheet=Registrations",
    headers: { "X-Candidate-Name": "Someone Else" },
  });
  assert.equal(wrongName.status, 403);
  assert.equal((await env.MOCK_DB.get("Registrations", "json")).length, 1);

  const ok = await call(env, {
    method: "DELETE", path: "/api/Phone/901444444", query: "sheet=Registrations",
    headers: { "X-Candidate-Name": "Alice A" },
  });
  assert.equal(ok.status, 200);
  assert.equal((await env.MOCK_DB.get("Registrations", "json")).length, 0);
});

// ===========================================================================
// Registration behaviour
// ===========================================================================
test("a new registration returns a 6-digit candidate number and is unconfirmed", async () => {
  const env = makeEnv({ Settings: settingsSeed(), Registrations: [] });
  reset();
  const res = await call(env, { method: "POST", query: "sheet=Registrations", body: { data: candidate({ phone: "901555555" }) } });
  assert.equal(res.status, 201, res.text);
  assert.match(String(res.json.candidateNumber), /^\d{6}$/);
  assert.equal(res.json.requiresTelegram, true);
  const rows = await env.MOCK_DB.get("Registrations", "json");
  assert.equal(rows.length, 1);
  assert.equal(Boolean(rows[0].Confirmed), false);
  assert.equal(rows[0].Phone, "901555555");
});

test("re-registering the same person takes the newest slots instead of adding a row", async () => {
  const env = makeEnv({ Settings: settingsSeed(), Registrations: [] });
  reset();
  const phone = "901666666";
  const first = await call(env, { method: "POST", query: "sheet=Registrations", body: { data: candidate({ name: "Alice A", phone, speak: "12:00" }) } });
  assert.equal(first.status, 201);
  const second = await call(env, { method: "POST", query: "sheet=Registrations", body: { data: candidate({ name: "Alice A", phone, speak: "14:00" }) } });
  assert.equal(second.status, 200);
  assert.equal(second.json.updated, 1);
  assert.equal(second.json.candidateNumber, first.json.candidateNumber);

  const rows = await env.MOCK_DB.get("Registrations", "json");
  assert.equal(rows.length, 1, "no duplicate row");
  assert.match(rows[0].SpeakingTime, /^14:00/);
  assert.equal(Boolean(rows[0].Confirmed), false, "changing slots needs a fresh bot confirmation");
});

test("one phone number can hold two different people", async () => {
  const env = makeEnv({ Settings: settingsSeed(), Registrations: [] });
  reset();
  const phone = "901777777";
  const a = await call(env, { method: "POST", query: "sheet=Registrations", body: { data: candidate({ name: "Alice A", phone, speak: "12:00" }) } });
  const b = await call(env, { method: "POST", query: "sheet=Registrations", body: { data: candidate({ name: "Bob B", phone, speak: "13:00" }) } });
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  assert.notEqual(a.json.candidateNumber, b.json.candidateNumber);
  const rows = await env.MOCK_DB.get("Registrations", "json");
  assert.equal(rows.length, 2);
});

test("a speaking slot with one seat cannot be double-booked", async () => {
  const env = makeEnv({ Settings: settingsSeed(), Registrations: [] });
  reset();
  const a = await call(env, { method: "POST", query: "sheet=Registrations", body: { data: candidate({ name: "Alice A", phone: "901888881", speak: "12:00" }) } });
  assert.equal(a.status, 201, a.text);
  const b = await call(env, { method: "POST", query: "sheet=Registrations", body: { data: candidate({ name: "Bob B", phone: "901888882", speak: "12:00" }) } });
  assert.equal(b.status, 409, "second candidate must be refused");
  assert.equal(b.json.error, "SPEAKING_SLOT_FULL");
  const rows = await env.MOCK_DB.get("Registrations", "json");
  assert.equal(rows.filter((r) => /^12:00/.test(String(r.SpeakingTime))).length, 1);
});

test("a candidate holding a seat is not blocked by their own seat when re-registering", async () => {
  const env = makeEnv({ Settings: settingsSeed(), Registrations: [] });
  reset();
  const phone = "901888883";
  const a = await call(env, { method: "POST", query: "sheet=Registrations", body: { data: candidate({ name: "Alice A", phone, speak: "12:00" }) } });
  assert.equal(a.status, 201);
  const again = await call(env, { method: "POST", query: "sheet=Registrations", body: { data: candidate({ name: "Alice A", phone, speak: "12:00" }) } });
  assert.equal(again.status, 200, again.text);
  const rows = await env.MOCK_DB.get("Registrations", "json");
  assert.equal(rows.length, 1);
  assert.match(rows[0].SpeakingTime, /^12:00/);
});

test("main session capacity is enforced", async () => {
  const cfg = [{ ...SESSION_CONFIG[0], mainSeats: 1 }];
  const env = makeEnv({ Settings: { session_config: JSON.stringify(cfg), test_date: "" }, Registrations: [] });
  reset();
  const a = await call(env, { method: "POST", query: "sheet=Registrations", body: { data: candidate({ name: "Alice A", phone: "901888884", speak: "12:00" }) } });
  assert.equal(a.status, 201, a.text);
  const b = await call(env, { method: "POST", query: "sheet=Registrations", body: { data: candidate({ name: "Bob B", phone: "901888885", speak: "13:00" }) } });
  assert.equal(b.status, 409);
  assert.equal(b.json.error, "SESSION_FULL");
});

// ===========================================================================
// Bot privacy gate on results
// ===========================================================================
function botUpdate(chatId, text) {
  return { message: { message_id: 1, chat: { id: chatId }, from: { id: chatId }, text } };
}
async function botSays(env, chatId, text) {
  outbound = [];
  await worker.fetch(
    new Request("https://app.test/bot", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(botUpdate(chatId, text)),
    }),
    env,
    env.__ctx,
  );
  await env.drain();
  return messagesTo(chatId);
}

function seeded() {
  return {
    Settings: settingsSeed(),
    Registrations: [{ ...candidate({ name: "Alice A", phone: "901234567" }), CandidateNumber: "111111", Confirmed: true }],
    Results: [{ CandidateNumber: "111111", Name: "Alice A", Listening: "7,0", Reading: "7,5", Writing: "6,5", Speaking: "7,0", Overall: "7.0" }],
    TelegramUsers: {},
  };
}

test("results from an unlinked chat ask for the candidate number and leak nothing", async () => {
  const env = makeEnv(seeded());
  const msgs = await botSays(env, 501, "/results");
  const joined = msgs.join("\n");
  assert.match(joined, /Candidate Number/i);
  assert.doesNotMatch(joined, /Overall Band Score|7[,.]5/);
});

test("a candidate-number request asks for the phone first", async () => {
  const env = makeEnv(seeded());
  const msgs = await botSays(env, 502, "111111");
  const joined = msgs.join("\n");
  assert.match(joined, /phone number you registered with/i);
  assert.doesNotMatch(joined, /Overall Band Score/);
  assert.equal(telegramCalls().filter((c) => c.method === "sendDocument").length, 0);
});

test("a wrong phone is rejected and no result is released", async () => {
  const env = makeEnv(seeded());
  await botSays(env, 503, "111111");
  const msgs = await botSays(env, 503, "999999999");
  assert.match(msgs.join("\n"), /does not match/i);
  assert.equal(telegramCalls().filter((c) => c.method === "sendDocument").length, 0);
});

test("three wrong attempts close the request", async () => {
  const env = makeEnv(seeded());
  await botSays(env, 504, "111111");
  await botSays(env, 504, "999999991");
  await botSays(env, 504, "999999992");
  const last = await botSays(env, 504, "999999993");
  assert.match(last.join("\n"), /closed/i);
  assert.equal(await env.MOCK_DB.get("verify:504"), null);
});

test("the right phone releases the scores", async () => {
  const env = makeEnv(seeded());
  await botSays(env, 505, "111111");
  const msgs = await botSays(env, 505, "0901234567");
  assert.match(msgs.join("\n"), /Identity verified/i);
  assert.match(msgs.join("\n"), /Overall Band Score/);
});

test("another candidate's number cannot be unlocked with your own phone", async () => {
  const env = makeEnv({
    ...seeded(),
    Registrations: [
      { ...candidate({ name: "Alice A", phone: "901234567" }), CandidateNumber: "111111", Confirmed: true },
      { ...candidate({ name: "Bob B", phone: "902345678", speak: "13:00" }), CandidateNumber: "222222", Confirmed: true },
    ],
  });
  await botSays(env, 506, "222222");
  const msgs = await botSays(env, 506, "901234567");
  assert.match(msgs.join("\n"), /does not match/i);
  assert.doesNotMatch(msgs.join("\n"), /Overall Band Score/);
});

test("telegram-status never reveals a candidate number from a phone alone", async () => {
  const env = makeEnv({
    Settings: settingsSeed(),
    Registrations: [
      { ...candidate({ name: "Alice A", phone: "901777777" }), CandidateNumber: "123456", Confirmed: true },
    ],
  });
  reset();
  const phoneOnly = await call(env, { path: "/api/telegram-status", query: "Phone=901777777" });
  assert.equal(phoneOnly.status, 400);
  assert.ok(
    !String((phoneOnly.json || {}).candidateNumber || ""),
    "a phone alone must not yield the candidate number used to unlock results",
  );
  const both = await call(env, { path: "/api/telegram-status", query: "Phone=901777777&cn=123456" });
  assert.equal(both.status, 200);
  assert.equal(both.json.candidateNumber, "123456");
  assert.equal(both.json.confirmed, true);
  const wrongPhone = await call(env, { path: "/api/telegram-status", query: "Phone=901000111&cn=123456" });
  assert.equal(wrongPhone.status, 200);
  assert.equal(wrongPhone.json.confirmed, false);
  assert.equal(wrongPhone.json.candidateNumber, "");
});

// ===========================================================================
// Payment reminder (toggle, custom text, schedule)
// ===========================================================================
test("payment reminder reads its defaults from the admin endpoint", async () => {
  const env = makeEnv({ Settings: settingsSeed() });
  reset();
  const res = await call(env, { path: "/api/admin/payment-reminder", headers: { "X-Admin-Hash": ADMIN_HASH } });
  assert.equal(res.status, 200);
  assert.equal(res.json.enabled, false);
  assert.equal(res.json.hoursBefore, 48);
  assert.ok(res.json.defaultText);
});

test("admin can turn the reminder off and replace its text", async () => {
  const env = makeEnv({ Settings: settingsSeed() });
  reset();
  const saved = await call(env, {
    method: "POST", path: "/api/admin/payment-reminder", headers: { "X-Admin-Hash": ADMIN_HASH },
    body: { enabled: true, hoursBefore: 24, text: "Pay up, {{name}}." },
  });
  assert.equal(saved.status, 200);
  const readBack = await call(env, { path: "/api/admin/payment-reminder", headers: { "X-Admin-Hash": ADMIN_HASH } });
  assert.equal(readBack.json.enabled, true);
  assert.equal(readBack.json.hoursBefore, 24);
  assert.equal(readBack.json.text, "Pay up, {{name}}.");

  const off = await call(env, {
    method: "POST", path: "/api/admin/payment-reminder", headers: { "X-Admin-Hash": ADMIN_HASH },
    body: { enabled: false },
  });
  assert.equal(off.json.enabled, false);
});

test("the cron sends the custom reminder once, then stays quiet", async () => {
  const testDate = new Date(Date.now() + 30 * 3600 * 1000).toISOString();
  const env = makeEnv({
    Settings: settingsSeed({
      test_date: testDate,
      payment_reminder: JSON.stringify({ enabled: true, hoursBefore: 48, text: "REMINDER-TOKEN for you" }),
    }),
    Registrations: [{ ...candidate({ name: "Alice A", phone: "901234567" }), CandidateNumber: "111111" }],
    TelegramUsers: { 901234567: [777] },
  });
  reset();
  await worker.scheduled({ scheduledTime: Date.now() }, env, env.__ctx);
  await env.drain();
  const sent = messagesTo(777).join("\n");
  assert.match(sent, /REMINDER-TOKEN/);
  assert.equal(messagesTo(777).length, 1);

  reset();
  await worker.scheduled({ scheduledTime: Date.now() }, env, env.__ctx);
  await env.drain();
  assert.equal(messagesTo(777).length, 0, "must not send twice for the same test date");
});

test("no reminder goes out while the toggle is off", async () => {
  const testDate = new Date(Date.now() + 30 * 3600 * 1000).toISOString();
  const env = makeEnv({
    Settings: settingsSeed({
      test_date: testDate,
      payment_reminder: JSON.stringify({ enabled: false, hoursBefore: 48, text: "SHOULD-NOT-SEND" }),
    }),
    Registrations: [{ ...candidate({ name: "Alice A", phone: "901234567" }), CandidateNumber: "111111" }],
    TelegramUsers: { 901234567: [778] },
  });
  reset();
  await worker.scheduled({ scheduledTime: Date.now() }, env, env.__ctx);
  await env.drain();
  assert.equal(messagesTo(778).length, 0);
});

// ===========================================================================
// Broadcast preview recipients
// ===========================================================================
test("preview recipients are stored cleanly and deduplicated", async () => {
  const env = makeEnv({ Settings: settingsSeed() });
  reset();
  const saved = await call(env, {
    method: "POST", path: "/api/admin/broadcast-preview-recipients", headers: { "X-Admin-Hash": ADMIN_HASH },
    body: { recipients: ["111111", " 111111 ", "222222", ""] },
  });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.json.recipients, ["111111", "222222"]);
  const readBack = await call(env, { path: "/api/admin/broadcast-preview-recipients", headers: { "X-Admin-Hash": ADMIN_HASH } });
  assert.deepEqual(readBack.json.recipients, ["111111", "222222"]);
});

test("a broadcast preview reaches the admin plus the chosen candidates only", async () => {
  const env = makeEnv({
    Settings: settingsSeed({ broadcast_preview_recipients: JSON.stringify(["111111"]) }),
    Registrations: [
      { ...candidate({ name: "Alice A", phone: "901234567" }), CandidateNumber: "111111" },
      { ...candidate({ name: "Bob B", phone: "902345678", speak: "13:00" }), CandidateNumber: "222222" },
    ],
    TelegramUsers: { 901234567: [601], 902345678: [602] },
  });
  reset();
  const res = await call(env, {
    method: "POST", path: "/api/admin/broadcast/preview", headers: { "X-Admin-Hash": ADMIN_HASH },
    body: { text: "PREVIEW TEXT" },
  });
  assert.equal(res.status, 200, res.text);
  assert.equal(messagesTo(601).join(""), "PREVIEW TEXT");
  assert.equal(messagesTo(602).length, 0, "unselected candidate must not receive the preview");
  assert.equal(messagesTo(ADMIN_TELEGRAM_ID).length, 1, "admin always gets the preview");
});

test("an unconfirmed bot hold expires and stops counting as a registration", async () => {
  const env = makeEnv({ Settings: settingsSeed(), Registrations: [] });
  reset();
  const oldTs = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  await env.MOCK_DB.put("Registrations", JSON.stringify([
    { ...candidate({ name: "Old Hold", phone: "901333331", speak: "15:00" }), CandidateNumber: "300001", Confirmed: false, PendingSince: oldTs },
    { ...candidate({ name: "Fresh Hold", phone: "901333332", speak: "16:00" }), CandidateNumber: "300002", Confirmed: false, PendingSince: new Date().toISOString() },
    { ...candidate({ name: "Confirmed", phone: "901333333", speak: "17:00" }), CandidateNumber: "300003", Confirmed: true, Timestamp: oldTs },
  ]));

  const res = await call(env, { method: "GET", path: "/api/search", query: "sheet=Registrations&phone=901333331" });
  assert.equal(res.status, 200, res.text);

  const rows = await env.MOCK_DB.get("Registrations", "json");
  const names = rows.map((r) => r.Name || r.name);
  assert.equal(names.includes("Old Hold"), false, "expired unconfirmed hold is removed");
  assert.equal(names.includes("Fresh Hold"), true, "hold inside the window is kept");
  assert.equal(names.includes("Confirmed"), true, "confirmed rows never expire");
});

test("an expired hold cannot be confirmed from the bot", async () => {
  const env = makeEnv({ Settings: settingsSeed(), Registrations: [] });
  reset();
  const oldTs = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  await env.MOCK_DB.put("Registrations", JSON.stringify([
    { ...candidate({ name: "Gone", phone: "901444441" }), CandidateNumber: "400001", Confirmed: false, PendingSince: oldTs },
  ]));
  const res = await call(env, { method: "GET", path: "/api/telegram-status", query: "cn=400001&phone=901444441" });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.confirmed, false, "expired hold is not reported as confirmed");
  assert.equal(String(res.json.candidateNumber || ""), "", "expired hold is not reported as a registration");
});

test("registration cards are operable by keyboard, not mouse only", async () => {
  const src = await readFile(path.join(HERE, "..", "app.js"), "utf8");
  assert.match(src, /function makeCardsAccessible\(\)/, "card a11y helper exists");
  assert.match(src, /el\.innerHTML = [\s\S]{0,200}?makeCardsAccessible\(\);/, "render() applies it to every step");
  assert.match(src, /setAttribute\("role", isRadio \? "radio" : "button"\)/, "cards get button/radio roles");
  assert.match(src, /setAttribute\("tabindex", blocked \? "-1" : "0"\)/, "selectable cards are tab stops");
  assert.match(src, /addEventListener\("keydown"/, "Enter/Space activate the focused card");
});
