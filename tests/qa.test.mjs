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
import { createHmac } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { adminCookie } from "./signed-in.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Test-only admin hash, handed to the Worker as the ADMIN_PASSWORD_HASH secret.
const ADMIN_HASH = "a".repeat(64);
const ADMIN_COOKIE = await adminCookie(ADMIN_HASH);
const TEST_GAS_SECRET = "unit-test-gas-secret";
const ADMIN_TELEGRAM_ID = 85075658;
const TEST_BOT_TOKEN = "unit-test-placeholder";
// What the Worker gives Telegram when no TELEGRAM_WEBHOOK_SECRET is configured.
const HOOK_SECRET = createHmac("sha256", "mock-webhook").update(TEST_BOT_TOKEN).digest("hex").slice(0, 48);

// worker.js is a module with no package.json "type": "module", so a copy is
// loaded as .mjs instead of touching the project manifest.
async function loadWorker() {
  const src = await readFile(path.join(HERE, "..", "worker.js"), "utf8");
  const dir = await mkdtemp(path.join(tmpdir(), "mock-qa-"));
  const file = path.join(dir, "worker.mjs");
  await writeFile(file, src);
  for (const f of ["auth.js", "marking.js", "report.js", "backup.js"]) await writeFile(path.join(dir, f), await readFile(path.join(HERE, "..", f), "utf8"));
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
    ADMIN_PASSWORD_HASH: ADMIN_HASH,
    GAS_SECRET: TEST_GAS_SECRET,
    __docDelay: 0, // do not wait for the page to upload its result document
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
    session_day_config: JSON.stringify({ dayStart: "08:00", dayClose: "18:00", dayCloseOverride: true }),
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
  const ok = await call(env, { query: "sheet=Registrations", headers: { Cookie: ADMIN_COOKIE } });
  assert.equal(ok.status, 200);
});

test("results read requires the admin hash", async () => {
  const env = makeEnv({ Settings: settingsSeed(), Results: [{ CandidateNumber: "111111", Overall: "7.0" }] });
  reset();
  assert.equal((await call(env, { query: "sheet=Results" })).status, 403);
  assert.equal((await call(env, { query: "sheet=Results", headers: { Cookie: ADMIN_COOKIE } })).status, 200);
});

test("settings cannot be written without the admin hash", async () => {
  const env = makeEnv({ Settings: settingsSeed() });
  reset();
  const bad = await call(env, { method: "POST", query: "sheet=Settings", body: { data: { Key: "test_date", Value: "x" } } });
  assert.equal(bad.status, 403);
  const good = await call(env, {
    method: "POST", query: "sheet=Settings", headers: { Cookie: ADMIN_COOKIE },
    body: { data: { Key: "test_date", Value: "2026-05-01" } },
  });
  assert.equal(good.status, 200);
});

test("a registration is found only with the phone and the exact name, and without its number", async () => {
  const env = makeEnv({
    Settings: settingsSeed(),
    Registrations: [candidate({ phone: "901111111" })],
  });
  reset();
  assert.equal((await call(env, { path: "/api/search", query: "sheet=Registrations" })).status, 403);
  const phoneOnly = await call(env, { path: "/api/search", query: "sheet=Registrations&Phone=901111111" });
  assert.deepEqual(phoneOnly.json, [], "a phone alone tells nothing");
  const scoped = await call(env, { path: "/api/search", query: "sheet=Registrations&Phone=901111111", headers: { "X-Candidate-Name": "Alice A" } });
  assert.equal(scoped.status, 200);
  assert.equal(scoped.json.length, 1);
  assert.equal(scoped.json[0].Phone, "901111111");
  assert.equal(scoped.json[0].CandidateNumber, undefined);
  assert.equal((await call(env, { path: "/api/search", query: "sheet=Results&Phone=901111111" })).status, 403);
});

test("admin endpoints require the admin hash", async () => {
  const env = makeEnv({ Settings: settingsSeed() });
  for (const p of ["/api/admin/bot-stats", "/api/admin/payment-reminder", "/api/admin/broadcast-preview-recipients"]) {
    reset();
    assert.equal((await call(env, { path: p })).status, 403, p + " must be gated");
    assert.equal((await call(env, { path: p, headers: { Cookie: ADMIN_COOKIE } })).status, 200, p + " with hash");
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

test("DELETE accepts the candidate number after staff corrected the name, and removes only that row", async () => {
  const env = makeEnv({
    Settings: settingsSeed(),
    Registrations: [
      { ...candidate({ name: "Corrected Name", phone: "901555111" }), CandidateNumber: "444444", Confirmed: true },
      { ...candidate({ name: "Brother B", phone: "901555111" }), CandidateNumber: "555555", Confirmed: true },
    ],
  });
  reset();
  const wrong = await call(env, {
    method: "DELETE", path: "/api/Phone/998901555111", query: "sheet=Registrations",
    headers: { "X-Candidate-Name": "Old Name", "X-Candidate-Number": "999999" },
  });
  assert.equal(wrong.status, 403);
  const otherPhone = await call(env, {
    method: "DELETE", path: "/api/Phone/998901555222", query: "sheet=Registrations",
    headers: { "X-Candidate-Name": "Old Name", "X-Candidate-Number": "444444" },
  });
  assert.equal(otherPhone.status, 403, "the number works only with its own phone");
  const ok = await call(env, {
    method: "DELETE", path: "/api/Phone/998901555111", query: "sheet=Registrations",
    headers: { "X-Candidate-Name": "Old Name", "X-Candidate-Number": "444444" },
  });
  assert.equal(ok.status, 200);
  const left = await env.MOCK_DB.get("Registrations", "json");
  assert.deepEqual(left.map((r) => r.CandidateNumber), ["555555"]);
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
  const res = await call(env, { method: "POST", query: "sheet=Registrations", headers: { Cookie: ADMIN_COOKIE }, body: { data: candidate({ phone: "901555555" }) } });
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
  const first = await call(env, { method: "POST", query: "sheet=Registrations", headers: { Cookie: ADMIN_COOKIE }, body: { data: candidate({ name: "Alice A", phone, speak: "12:00" }) } });
  assert.equal(first.status, 201);
  const second = await call(env, { method: "POST", query: "sheet=Registrations", headers: { Cookie: ADMIN_COOKIE }, body: { data: candidate({ name: "Alice A", phone, speak: "14:00" }) } });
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
  const a = await call(env, { method: "POST", query: "sheet=Registrations", headers: { Cookie: ADMIN_COOKIE }, body: { data: candidate({ name: "Alice A", phone, speak: "12:00" }) } });
  const b = await call(env, { method: "POST", query: "sheet=Registrations", headers: { Cookie: ADMIN_COOKIE }, body: { data: candidate({ name: "Bob B", phone, speak: "13:00" }) } });
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  assert.notEqual(a.json.candidateNumber, b.json.candidateNumber);
  const rows = await env.MOCK_DB.get("Registrations", "json");
  assert.equal(rows.length, 2);
});

test("a speaking slot with one seat cannot be double-booked", async () => {
  const env = makeEnv({ Settings: settingsSeed(), Registrations: [] });
  reset();
  const a = await call(env, { method: "POST", query: "sheet=Registrations", headers: { Cookie: ADMIN_COOKIE }, body: { data: candidate({ name: "Alice A", phone: "901888881", speak: "12:00" }) } });
  assert.equal(a.status, 201, a.text);
  const b = await call(env, { method: "POST", query: "sheet=Registrations", headers: { Cookie: ADMIN_COOKIE }, body: { data: candidate({ name: "Bob B", phone: "901888882", speak: "12:00" }) } });
  assert.equal(b.status, 409, "second candidate must be refused");
  assert.equal(b.json.error, "SPEAKING_SLOT_FULL");
  const rows = await env.MOCK_DB.get("Registrations", "json");
  assert.equal(rows.filter((r) => /^12:00/.test(String(r.SpeakingTime))).length, 1);
});

test("a candidate holding a seat is not blocked by their own seat when re-registering", async () => {
  const env = makeEnv({ Settings: settingsSeed(), Registrations: [] });
  reset();
  const phone = "901888883";
  const a = await call(env, { method: "POST", query: "sheet=Registrations", headers: { Cookie: ADMIN_COOKIE }, body: { data: candidate({ name: "Alice A", phone, speak: "12:00" }) } });
  assert.equal(a.status, 201);
  const again = await call(env, { method: "POST", query: "sheet=Registrations", headers: { Cookie: ADMIN_COOKIE }, body: { data: candidate({ name: "Alice A", phone, speak: "12:00" }) } });
  assert.equal(again.status, 200, again.text);
  const rows = await env.MOCK_DB.get("Registrations", "json");
  assert.equal(rows.length, 1);
  assert.match(rows[0].SpeakingTime, /^12:00/);
});

test("main session capacity is enforced", async () => {
  const cfg = [{ ...SESSION_CONFIG[0], mainSeats: 1 }];
  const env = makeEnv({ Settings: settingsSeed({ session_config: JSON.stringify(cfg) }), Registrations: [] });
  reset();
  const a = await call(env, { method: "POST", query: "sheet=Registrations", headers: { Cookie: ADMIN_COOKIE }, body: { data: candidate({ name: "Alice A", phone: "901888884", speak: "12:00" }) } });
  assert.equal(a.status, 201, a.text);
  const b = await call(env, { method: "POST", query: "sheet=Registrations", headers: { Cookie: ADMIN_COOKIE }, body: { data: candidate({ name: "Bob B", phone: "901888885", speak: "13:00" }) } });
  assert.equal(b.status, 409);
  assert.equal(b.json.error, "SESSION_FULL");
});

// ===========================================================================
// Bot privacy gate on results
// ===========================================================================
function botUpdate(chatId, text) {
  return { message: { message_id: 1, chat: { id: chatId }, from: { id: chatId }, text } };
}
async function sendUpdate(env, update) {
  outbound = [];
  const res = await worker.fetch(
    new Request("https://app.test/bot", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": HOOK_SECRET },
      body: JSON.stringify(update),
    }),
    env,
    env.__ctx,
  );
  await env.drain();
  return res;
}
async function botSays(env, chatId, text) {
  await sendUpdate(env, botUpdate(chatId, text));
  return messagesTo(chatId);
}
// Telegram's own "share my number" button; owner = whose contact card it is.
async function sharesPhone(env, chatId, phone, owner = chatId) {
  await sendUpdate(env, { message: { message_id: 2, chat: { id: chatId, type: "private" }, from: { id: chatId }, contact: { phone_number: phone, user_id: owner, first_name: "T" } } });
  return messagesTo(chatId);
}
async function presses(env, chatId, data) {
  await sendUpdate(env, { callback_query: { id: "q", from: { id: chatId, first_name: "T" }, data, message: { message_id: 3, chat: { id: chatId, type: "private" }, text: "x" } } });
  return messagesTo(chatId);
}
const SCORES = /Overall band|7[,.]5/;

function seeded() {
  return {
    Settings: settingsSeed(),
    Registrations: [{ ...candidate({ name: "Alice A", phone: "901234567" }), CandidateNumber: "111111", Confirmed: true }],
    Results: [{ CandidateNumber: "111111", Name: "Alice A", Listening: "7,0", Reading: "7,5", Writing: "6,5", Speaking: "7,0", Overall: "7.0" }],
    TelegramUsers: {},
  };
}

test("results from an unknown chat ask for the Telegram number and leak nothing", async () => {
  const env = makeEnv(seeded());
  for (const text of ["/results", "111111", "/results 111111"]) {
    const joined = (await botSays(env, 501, text)).join("\n");
    assert.match(joined, /Confirm my phone number/i, text);
    assert.doesNotMatch(joined, SCORES);
    assert.equal(telegramCalls().filter((c) => c.method === "sendDocument").length, 0);
  }
  const ask = telegramCalls().find((c) => c.method === "sendMessage");
  assert.equal(ask.payload.reply_markup.keyboard[0][0].request_contact, true);
});

test("typing the right phone number no longer opens results", async () => {
  const env = makeEnv(seeded());
  await botSays(env, 503, "111111");
  for (const typed of ["0901234567", "+998 90 123 45 67", "901234567"]) {
    const joined = (await botSays(env, 503, typed)).join("\n");
    assert.match(joined, /not enough/i);
    assert.doesNotMatch(joined, SCORES);
  }
  assert.doesNotMatch((await botSays(env, 503, "/results")).join("\n"), SCORES);
});

test("the number shared by Telegram opens the results at once", async () => {
  const env = makeEnv(seeded());
  assert.match((await sharesPhone(env, 505, "998901234567")).join("\n"), SCORES);
  assert.match((await botSays(env, 505, "/results")).join("\n"), SCORES);
  assert.match((await botSays(env, 505, "111111")).join("\n"), SCORES);
});

test("somebody else's contact card, or a foreign number with the same ending, proves nothing", async () => {
  const env = makeEnv(seeded());
  assert.doesNotMatch((await sharesPhone(env, 507, "998901234567", 999)).join("\n"), SCORES);
  assert.doesNotMatch((await sharesPhone(env, 507, "447901234567")).join("\n"), SCORES);
  assert.doesNotMatch((await botSays(env, 507, "111111")).join("\n"), SCORES);
});

test("another candidate's number stays closed, with the same answer as an unknown one", async () => {
  const env = makeEnv({
    ...seeded(),
    Registrations: [
      { ...candidate({ name: "Alice A", phone: "901234567" }), CandidateNumber: "111111", Confirmed: true },
      { ...candidate({ name: "Bob B", phone: "902345678", speak: "13:00" }), CandidateNumber: "222222", Confirmed: true },
    ],
  });
  await sharesPhone(env, 506, "998902345678");
  const other = (await botSays(env, 506, "111111")).join("\n");
  const none = (await botSays(env, 506, "987654")).join("\n");
  assert.doesNotMatch(other, SCORES);
  assert.doesNotMatch(other, /Alice/);
  assert.equal(other.replace("111111", "N"), none.replace("987654", "N"));
  assert.doesNotMatch((await presses(env, 506, "res:111111")).join("\n"), SCORES, "a forged button press is refused too");
});

test("the test centre can allow a candidate whose Telegram number is different", async () => {
  const env = makeEnv(seeded());
  await sharesPhone(env, 508, "998909999999");
  await botSays(env, 508, "111111");
  await presses(env, 508, "ra:111111");
  const ask = telegramCalls().find((c) => Number(c.payload.chat_id) === ADMIN_TELEGRAM_ID);
  assert.match(ask.payload.text, /Alice A/);
  assert.doesNotMatch((await presses(env, 508, "ga:111111:508")).join("\n"), SCORES, "only an admin can allow");
  await presses(env, ADMIN_TELEGRAM_ID, "ga:111111:508");
  assert.match(messagesTo(508).join("\n"), SCORES);
});

test("a one-time results link works once", async () => {
  const env = makeEnv(seeded());
  reset();
  const res = await call(env, { method: "POST", path: "/api/admin/candidate", headers: { Cookie: ADMIN_COOKIE }, body: { cn: "111111", action: "results-link" } });
  const code = res.json.link.split("start=")[1];
  assert.match((await botSays(env, 509, "/start " + code)).join("\n"), SCORES);
  assert.doesNotMatch((await botSays(env, 510, "/start " + code)).join("\n"), SCORES);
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
  const res = await call(env, { path: "/api/admin/payment-reminder", headers: { Cookie: ADMIN_COOKIE } });
  assert.equal(res.status, 200);
  assert.equal(res.json.enabled, false);
  assert.equal(res.json.hoursBefore, 48);
  assert.ok(res.json.defaultText);
});

test("admin can turn the reminder off and replace its text", async () => {
  const env = makeEnv({ Settings: settingsSeed() });
  reset();
  const saved = await call(env, {
    method: "POST", path: "/api/admin/payment-reminder", headers: { Cookie: ADMIN_COOKIE },
    body: { enabled: true, hoursBefore: 24, text: "Pay up, {{name}}." },
  });
  assert.equal(saved.status, 200);
  const readBack = await call(env, { path: "/api/admin/payment-reminder", headers: { Cookie: ADMIN_COOKIE } });
  assert.equal(readBack.json.enabled, true);
  assert.equal(readBack.json.hoursBefore, 24);
  assert.equal(readBack.json.text, "Pay up, {{name}}.");

  const off = await call(env, {
    method: "POST", path: "/api/admin/payment-reminder", headers: { Cookie: ADMIN_COOKIE },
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
    Registrations: [{ ...candidate({ name: "Alice A", phone: "901234567" }), CandidateNumber: "111111", Confirmed: true }],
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
    Registrations: [{ ...candidate({ name: "Alice A", phone: "901234567" }), CandidateNumber: "111111", Confirmed: true }],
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
    method: "POST", path: "/api/admin/broadcast-preview-recipients", headers: { Cookie: ADMIN_COOKIE },
    body: { recipients: ["111111", " 111111 ", "222222", ""] },
  });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.json.recipients, ["111111", "222222"]);
  const readBack = await call(env, { path: "/api/admin/broadcast-preview-recipients", headers: { Cookie: ADMIN_COOKIE } });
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
    method: "POST", path: "/api/admin/broadcast/preview", headers: { Cookie: ADMIN_COOKIE },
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
  const src = await readFile(path.join(HERE, "..", "public", "app.js"), "utf8");
  assert.match(src, /function makeCardsAccessible\(\)/, "card a11y helper exists");
  assert.match(src, /showScreen\(el, html[\s\S]{0,200}?makeCardsAccessible\(\);/, "render() applies it to every step");
  assert.match(src, /setAttribute\("role", isRadio \? "radio" : "button"\)/, "cards get button/radio roles");
  assert.match(src, /setAttribute\("tabindex", blocked \? "-1" : "0"\)/, "selectable cards are tab stops");
  assert.match(src, /addEventListener\("keydown"/, "Enter/Space activate the focused card");
});

// ===========================================================================
// Security: secrets, closed pass-through
// ===========================================================================
function gasCalls() {
  return outbound
    .filter((c) => c.url.includes("script.google.com"))
    .map((c) => { try { return JSON.parse(c.body || "{}"); } catch (e) { return {}; } });
}

test("admin access is refused when no admin secret is configured", async () => {
  const env = makeEnv({ Settings: settingsSeed() });
  delete env.ADMIN_PASSWORD_HASH;
  reset();
  const res = await call(env, { path: "/api/admin/bot-stats", headers: { Cookie: ADMIN_COOKIE } });
  assert.equal(res.status, 403);
});

test("the old hard-coded admin hash no longer works", async () => {
  const env = makeEnv({ Settings: settingsSeed() });
  reset();
  const leaked = "4e00966f7d1e666e33b9f63bfad60646e023890a664d10a2e9df11331c46d976";
  const res = await call(env, { path: "/api/admin/bot-stats", headers: { "X-Admin-Hash": leaked } });
  assert.equal(res.status, 403);
});

test("requests without a known sheet are refused, not passed to Apps Script", async () => {
  const env = makeEnv({ Settings: settingsSeed() });
  reset();
  for (const req of [
    { path: "/api/search" },
    { method: "DELETE", path: "/api/Phone/998901234567" },
    { method: "POST", path: "/api", body: { data: { Name: "x" } } },
    { path: "/api/search", query: "sheet=Teachers" },
  ]) {
    const res = await call(env, req);
    assert.equal(res.status, 400, JSON.stringify(req));
  }
  assert.equal(gasCalls().length, 0, "nothing reached Apps Script");
});

test("every Apps Script call carries the shared secret", async () => {
  const env = makeEnv({ Settings: settingsSeed(), Registrations: [] });
  reset();
  await call(env, { method: "POST", query: "sheet=Registrations", headers: { Cookie: ADMIN_COOKIE }, body: { data: candidate({ phone: "901212121" }) } });
  const calls = gasCalls();
  assert.ok(calls.length > 0);
  for (const c of calls) assert.equal(c.secret, TEST_GAS_SECRET);
});

// ===========================================================================
// Registrations sheet mirror
// ===========================================================================
test("a registration mirrors the whole sheet with the phone as text", async () => {
  const env = makeEnv({ Settings: settingsSeed(), Registrations: [] });
  reset();
  const res = await call(env, { method: "POST", query: "sheet=Registrations", headers: { Cookie: ADMIN_COOKIE }, body: { data: candidate({ name: "Ali V", phone: "901234500" }) } });
  assert.equal(res.status, 201);
  const mirrors = gasCalls().filter((c) => c.method === "REPLACE" && c.sheet === "Registrations");
  assert.ok(mirrors.length >= 1, "sheet mirror sent");
  const m = mirrors[mirrors.length - 1].body;
  const phoneCol = m.headers.indexOf("Phone");
  assert.ok(phoneCol >= 0);
  assert.equal(m.rows.length, 1);
  assert.equal(m.rows[0][phoneCol], "+998 90 123 45 00");
  assert.ok(m.textColumns.includes("Phone"));
  assert.ok(!m.headers.includes("PhoneText") && !m.headers.includes("speakingtime"));
  assert.equal(m.rows[0][m.headers.indexOf("Confirmed")], "Pending");
});

test("deleting a registration updates the sheet mirror", async () => {
  const env = makeEnv({
    Settings: settingsSeed(),
    Registrations: [{ ...candidate({ name: "Del Me", phone: "901000222" }), CandidateNumber: "333333", Confirmed: true }],
  });
  reset();
  const res = await call(env, {
    method: "DELETE", path: "/api/Phone/998901000222", query: "sheet=Registrations",
    headers: { "X-Candidate-Name": "Del Me" },
  });
  assert.equal(res.status, 200);
  const mirrors = gasCalls().filter((c) => c.method === "REPLACE");
  assert.equal(mirrors[mirrors.length - 1].body.rows.length, 0);
});

// ===========================================================================
// Results from the test pages
// ===========================================================================
test("test pages can submit band scores without the admin password", async () => {
  const env = makeEnv(seeded());
  reset();
  const res = await call(env, {
    method: "POST", path: "/api/results/submit",
    body: { CandidateNumber: "111111", Name: "Alice A", Listening: "6,5", Reading: "7", TestID: "Test_9" },
  });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.verified, true);
  const list = await env.MOCK_DB.get("Results", "json");
  const row = list.find((r) => r.TestID === "Test_9");
  assert.equal(row.Listening, "6,5");
  assert.equal(row.Reading, "7,0");
  const up = gasCalls().find((c) => c.method === "UPSERT" && c.sheet === "Results");
  assert.ok(up, "results sheet upsert sent");
  assert.deepEqual(up.body.match, ["CandidateNumber", "TestID"]);
  assert.equal(up.body.data.Writing, undefined, "teacher columns are not overwritten");
});

test("submitting the same test twice updates one result instead of adding another", async () => {
  const env = makeEnv(seeded());
  reset();
  const body = { CandidateNumber: "111111", Listening: "5", Reading: "5", TestID: "Test_10" };
  await call(env, { method: "POST", path: "/api/results/submit", body });
  const again = await call(env, { method: "POST", path: "/api/results/submit", body: { ...body, Listening: "6" } });
  assert.equal(again.json.updated, true);
  const list = (await env.MOCK_DB.get("Results", "json")).filter((r) => r.TestID === "Test_10");
  assert.equal(list.length, 1);
  assert.equal(list[0].Listening, "6,0");
});

test("results submit rejects bad candidate numbers and impossible bands", async () => {
  const env = makeEnv(seeded());
  reset();
  assert.equal((await call(env, { method: "POST", path: "/api/results/submit", body: { CandidateNumber: "12", Listening: "5", Reading: "5" } })).status, 400);
  assert.equal((await call(env, { method: "POST", path: "/api/results/submit", body: { CandidateNumber: "111111", Listening: "9.7", Reading: "5" } })).status, 400);
  const unknown = await call(env, { method: "POST", path: "/api/results/submit", body: { CandidateNumber: "999999", Listening: "5", Reading: "5" } });
  assert.equal(unknown.status, 200);
  assert.equal(unknown.json.verified, false, "stored but flagged");
});

test("platform attempts: retries of one attempt update one row and record attempt, content and renderer", async () => {
  const env = makeEnv(seeded());
  reset();
  const body = { CandidateNumber: "111111", Listening: "7", Reading: "7", TestID: "test-1",
    AttemptID: "33f83ffa-0b1d-47bc-9b93-5cf6bcfe3e3a", ContentHash: "L:1565821b485675b9 R:c958e896da3afe6b", RendererVersion: "1.0.0" };
  await call(env, { method: "POST", path: "/api/results/submit", body });
  await call(env, { method: "POST", path: "/api/results/submit", body });
  const list = (await env.MOCK_DB.get("Results", "json")).filter((r) => r.TestID === "test-1");
  assert.equal(list.length, 1, "a retried attempt never adds a second row");
  assert.equal(list[0].AttemptID, body.AttemptID);
  assert.equal(list[0].ContentHash, body.ContentHash);
  assert.equal(list[0].RendererVersion, "1.0.0");
  const up = gasCalls().filter((c) => c.method === "UPSERT" && c.sheet === "Results").pop();
  assert.equal(up.body.data.AttemptID, body.AttemptID);
});

test("test keys are served only for a known test and module, and only for matching content", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-25T12:00:00Z") }); // handing out keys ended on 26 December
  const env = makeEnv(seeded());
  await env.MOCK_DB.put("testkey:test-1", JSON.stringify({ contentHashes: { reading: "abc123" }, reading: { 1: "TRUE" } }));
  const ok = await call(env, { method: "POST", path: "/api/tests/key", body: { testId: "test-1", module: "reading", contentHash: "abc123" } });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual(ok.json.key, { 1: "TRUE" });
  assert.equal((await call(env, { method: "POST", path: "/api/tests/key", body: { testId: "test-1", module: "reading", contentHash: "other" } })).status, 409);
  // The version from before an update still has its own key.
  await env.MOCK_DB.put("testkey:test-1@reading@0ld0ld0ld0", JSON.stringify({ key: { 1: "FALSE" } }));
  assert.deepEqual((await call(env, { method: "POST", path: "/api/tests/key", body: { testId: "test-1", module: "reading", contentHash: "0ld0ld0ld0" } })).json.key, { 1: "FALSE" });
  assert.equal((await call(env, { method: "POST", path: "/api/tests/key", body: { testId: "test-1", module: "reading", contentHash: "../../x@y" } })).status, 409);
  assert.equal((await call(env, { method: "POST", path: "/api/tests/key", body: { testId: "test-1", module: "listening" } })).status, 404);
  assert.equal((await call(env, { method: "POST", path: "/api/tests/key", body: { testId: "../Registrations", module: "reading" } })).status, 400);
  assert.equal((await call(env, { method: "POST", path: "/api/tests/key", body: { testId: "test-1", module: "Registrations" } })).status, 400);
  t.mock.timers.setTime(Date.parse("2026-12-26T12:00:00Z"));
  assert.notEqual((await call(env, { method: "POST", path: "/api/tests/key", body: { testId: "test-1", module: "reading", contentHash: "abc123" } })).status, 200);
});

// ===========================================================================
// Test-cycle cleanup
// ===========================================================================
function pastTestSeed(extra = {}) {
  const oldDate = new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString();
  return {
    Settings: settingsSeed({ test_date: oldDate, cleanup_delay_days: "30", ...extra }),
    Registrations: [{ ...candidate({ name: "Old Student", phone: "901234567" }), CandidateNumber: "111111", Confirmed: true }],
    Results: [{ CandidateNumber: "111111", Name: "Old Student", Listening: "7,0", Reading: "7,5", Writing: "6,5", Speaking: "7,0", Overall: "7.0" }],
    TelegramUsers: { 901234567: [808] },
    Seats: { s1: 3 },
  };
}

test("setting a new test date after the old test day clears the old data", async () => {
  const env = makeEnv(pastTestSeed());
  reset();
  const newDate = new Date(Date.now() + 10 * 24 * 3600 * 1000).toISOString();
  const res = await call(env, {
    method: "PATCH", path: "/api/Key/test_date", query: "sheet=Settings",
    headers: { Cookie: ADMIN_COOKIE }, body: { Value: newDate },
  });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.clearedOldTest, 1);
  assert.deepEqual(await env.MOCK_DB.get("Registrations", "json"), []);
  assert.deepEqual(await env.MOCK_DB.get("Seats", "json"), {});
  const settings = await env.MOCK_DB.get("Settings", "json");
  assert.equal(settings.test_date, newDate);
  const mirrors = gasCalls().filter((c) => c.method === "REPLACE");
  assert.equal(mirrors[mirrors.length - 1].body.rows.length, 0, "Registrations sheet emptied");
  const ledger = await env.MOCK_DB.get("CandidateLedger", "json");
  assert.equal(ledger["111111"].p, "901234567");
  assert.ok((await env.MOCK_DB.get("Results", "json")).length === 1, "results kept");
});

test("changing the date before the old test day is over keeps registrations", async () => {
  const soon = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
  const env = makeEnv({ ...pastTestSeed(), Settings: settingsSeed({ test_date: soon }) });
  reset();
  const later = new Date(Date.now() + 5 * 24 * 3600 * 1000).toISOString();
  const res = await call(env, {
    method: "PATCH", path: "/api/Key/test_date", query: "sheet=Settings",
    headers: { Cookie: ADMIN_COOKIE }, body: { Value: later },
  });
  assert.equal(res.json.clearedOldTest, 0);
  assert.equal((await env.MOCK_DB.get("Registrations", "json")).length, 1);
});

test("results can still be opened from the bot after the cleanup", async () => {
  const env = makeEnv(pastTestSeed());
  reset();
  await call(env, {
    method: "PATCH", path: "/api/Key/test_date", query: "sheet=Settings",
    headers: { Cookie: ADMIN_COOKIE }, body: { Value: new Date(Date.now() + 9 * 864e5).toISOString() },
  });
  assert.doesNotMatch((await botSays(env, 909, "901234567")).join("\n"), SCORES);
  assert.match((await sharesPhone(env, 909, "+998901234567")).join("\n"), SCORES);
});

test("candidate numbers from earlier tests are never issued again", async () => {
  // The generator's first pick is a number used in an earlier test (ledger);
  // it must skip it and take the next pick.
  const env = makeEnv({ Settings: settingsSeed(), Registrations: [], CandidateLedger: { 555555: { p: "901000000", n: "Old", d: "x" } } });
  reset();
  const picks = [(555555 - 100000 + 0.5) / 900000, (444444 - 100000 + 0.5) / 900000];
  const realRandom = Math.random;
  Math.random = () => (picks.length ? picks.shift() : realRandom());
  try {
    const res = await call(env, { method: "POST", query: "sheet=Registrations", headers: { Cookie: ADMIN_COOKIE }, body: { data: candidate({ phone: "901999000" }) } });
    assert.equal(res.json.candidateNumber, "444444");
  } finally {
    Math.random = realRandom;
  }
});

// ===========================================================================
// Reminders
// ===========================================================================
test("a reminder whose hour was missed still goes out (once) on the next run", async () => {
  // Default schedule fires 9h before; the test is 6h away, so it is 3h late.
  const testDate = new Date(Date.now() + 6 * 3600 * 1000).toISOString();
  const env = makeEnv({
    Settings: settingsSeed({ test_date: testDate }),
    Registrations: [{ ...candidate({ name: "Late Larry", phone: "901234567" }), CandidateNumber: "111111", Confirmed: true }],
    TelegramUsers: { 901234567: [606] },
  });
  reset();
  await worker.scheduled({ scheduledTime: Date.now() }, env, env.__ctx);
  await env.drain();
  assert.equal(messagesTo(606).length, 1, "late reminder sent");
  reset();
  await worker.scheduled({ scheduledTime: Date.now() }, env, env.__ctx);
  await env.drain();
  assert.equal(messagesTo(606).length, 0, "not sent twice");
});

test("the payment reminder is not repeated when a scheduled reminder fires the same hour", async () => {
  const testDate = new Date(Date.now() + 8 * 3600 * 1000).toISOString();
  const env = makeEnv({
    Settings: settingsSeed({
      test_date: testDate,
      payment_reminder: JSON.stringify({ enabled: true, hoursBefore: 24, text: "PAY-TOKEN" }),
    }),
    Registrations: [{ ...candidate({ name: "Pat P", phone: "901234567" }), CandidateNumber: "111111", Confirmed: true }],
    TelegramUsers: { 901234567: [707] },
  });
  reset();
  await worker.scheduled({ scheduledTime: Date.now() }, env, env.__ctx);
  await env.drain();
  assert.equal(messagesTo(707).filter((m) => /PAY-TOKEN/.test(m)).length, 1);
  reset();
  await worker.scheduled({ scheduledTime: Date.now() }, env, env.__ctx);
  await env.drain();
  assert.equal(messagesTo(707).filter((m) => /PAY-TOKEN/.test(m)).length, 0, "payment reminder must not repeat");
});

// ===========================================================================
// Telegram linking needs the private code
// ===========================================================================
test("the private link code confirms the registration and links the chat", async () => {
  const env = makeEnv({ Settings: settingsSeed(), Registrations: [] });
  reset();
  const res = await call(env, { method: "POST", query: "sheet=Registrations", headers: { Cookie: ADMIN_COOKIE }, body: { data: candidate({ name: "Tok En", phone: "901313131" }) } });
  assert.match(res.json.linkToken, /^k[A-Za-z0-9]{20}$/);
  await botSays(env, 4242, "/start " + res.json.linkToken);
  const rows = await env.MOCK_DB.get("Registrations", "json");
  assert.equal(rows[0].Confirmed, true);
  const users = await env.MOCK_DB.get("TelegramUsers", "json");
  assert.deepEqual(users["901313131"], [4242]);
});

test("a phone or candidate-number link cannot take over a confirmed registration", async () => {
  const env = makeEnv({
    Settings: settingsSeed(),
    Registrations: [{ ...candidate({ name: "Vic Tim", phone: "901414141" }), CandidateNumber: "414141", Confirmed: true, LinkToken: "k" + "A".repeat(20) }],
    TelegramUsers: { 901414141: [1111] },
  });
  await botSays(env, 6666, "/start 998901414141");
  await botSays(env, 6666, "/start 414141");
  const users = await env.MOCK_DB.get("TelegramUsers", "json");
  assert.deepEqual(users["901414141"], [1111], "attacker chat not linked");
  const results = await botSays(env, 6666, "/results");
  assert.doesNotMatch(results.join("\n"), SCORES);
});

test("link codes are never returned by roster reads", async () => {
  const env = makeEnv({
    Settings: settingsSeed(),
    Registrations: [{ ...candidate({ name: "Hid Den", phone: "901515151" }), CandidateNumber: "515151", LinkToken: "k" + "B".repeat(20) }],
  });
  reset();
  const scoped = await call(env, { path: "/api/search", query: "sheet=Registrations&Phone=901515151", headers: { "X-Candidate-Name": "Hid Den" } });
  assert.equal(scoped.json[0].LinkToken, undefined);
  const all = await call(env, { query: "sheet=Registrations", headers: { Cookie: ADMIN_COOKIE } });
  assert.equal(all.json[0].LinkToken, undefined);
});

test("with a webhook secret set, forged bot updates are refused", async () => {
  const env = makeEnv(seeded());
  env.TELEGRAM_WEBHOOK_SECRET = "hook-secret";
  reset();
  const forged = await worker.fetch(new Request("https://app.test/bot", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(botUpdate(ADMIN_TELEGRAM_ID, "/send_now")),
  }), env, env.__ctx);
  await env.drain();
  assert.equal(forged.status, 403);
  assert.equal(telegramCalls().length, 0);
});
