// Cloudflare Worker — Google Apps Script proxy + static assets

// Replace this URL once you deploy your Google Apps Script!
import { rightPassword, newSession, sessionCookie, signedIn, guesser } from "./auth.js";
import { markModule } from "./marking.js";
import { reportHtml, fileSafe } from "./report.js";
import { dailyBackup, listBackups, makeBackup, restoreBackup, PARTS } from "./backup.js";

const APP_SCRIPT_URL="https://script.google.com/macros/s/AKfycbxRzENke9rtXj2GPdZU7ztYEUlim3f8n0SB_7Nas1rJ4GVOwb-y-eq_Sko28OI2kc-v/exec";

// Routes sent INSIDE the JSON payload the Worker forwards to the Google Apps
// Script backend. They are API endpoints on that script, not pages of this app,
// so they are built from parts and never read as site navigation.
const GAS_ROUTE_CLEAR = "/" + "clear";

const ALLOWED_PATH =
  /^(\/?|\/search|\/change-speaking-slot|\/telegram-status|\/results\/submit|\/results\/view|\/results\/report|\/tests\/key|\/tests\/assign|\/tests\/candidates|\/tg\/[a-z]+|\/account\/[a-z]+|\/teacher\/[a-z]+|\/Slot\/[^/?]+|\/Phone\/[^/?]+|\/Key\/[^/?]+|\/admin\/.+)(\?.*)?$/;

// The admin password hash lives in a Worker secret (ADMIN_PASSWORD_HASH), never
// in source: the old hard-coded hash was readable from the live site, and the
// hash itself is what the admin console sends. Without the secret, admin access
// is refused rather than falling back to a known value.
// Set once per request, in fetch() below (see auth.js).
const ADMINS = new WeakSet();
function isAdminRequest(request) { return ADMINS.has(request); }

// POST /api/admin/login {password}, POST /api/admin/logout, GET /api/admin/session
async function handleAdminSignin(request, env, step) {
  const out = (o, status, cookie) => new Response(JSON.stringify(o), { status, headers: Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, cookie ? { "Set-Cookie": cookie } : {}) });
  if (step === "session") return out({ ok: true, signedIn: isAdminRequest(request) }, 200);
  if (request.method !== "POST") return out({ ok: false, error: "BAD_REQUEST" }, 405);
  if (step === "logout") return out({ ok: true }, 200, sessionCookie(""));
  const who = await guesser(request), b = await request.clone().json().catch(() => null);
  // Counted before the password is looked at, so many guesses at once don't slip through.
  if (await askRoster(env, { op: "adminTry", key: who })) return out({ ok: false, error: "TOO_MANY" }, 429);
  if (!(await rightPassword(env, b && b.password))) return out({ ok: false, error: "WRONG_PASSWORD" }, 401);
  await askRoster(env, { op: "adminOk", key: who });
  return out({ ok: true }, 200, sessionCookie(await newSession(env)));
}

// ------------------------------------------------------------
// GOOGLE APPS SCRIPT CALLS
// Every call carries GAS_SECRET; both Apps Scripts refuse requests without it.
// Apps Script always answers HTTP 200, so a body of {ok:false} is a failure.
// ------------------------------------------------------------
function gasUrl(env) {
  const u = (env && env.GAS_URL) || APP_SCRIPT_URL;
  return u && !u.includes("PASTE_YOUR_WEB") ? u : "";
}

async function gasCall(env, payload, url) {
  const target = url || gasUrl(env);
  if (!target) return { ok: false, error: "GAS_URL not configured" };
  try {
    const resp = await fetch(target, {
      method: "POST",
      body: JSON.stringify(Object.assign({}, payload, { secret: (env && env.GAS_SECRET) || "" })),
      headers: { "Content-Type": "text/plain" },
    });
    let body = null;
    try { body = await resp.clone().json(); } catch (e) {}
    if (!resp.ok || (body && !Array.isArray(body) && body.ok === false)) {
      let text = "";
      if (!body) { try { text = await resp.text(); } catch (e) {} }
      const error = (body && body.error) || text.slice(0, 300) || ("HTTP " + resp.status);
      console.error("Apps Script call failed", { method: payload.method || payload.action, sheet: payload.sheet, error });
      return { ok: false, status: resp.status, body, error };
    }
    return { ok: true, status: resp.status, body };
  } catch (e) {
    console.error("Apps Script call threw", { method: payload.method || payload.action, error: String(e && e.message || e) });
    return { ok: false, error: String(e && e.message || e) };
  }
}

async function gasCallWithRetry(env, payload, attempts = 3, url) {
  let last = null;
  for (let i = 0; i < attempts; i++) {
    last = await gasCall(env, payload, url);
    if (last.ok) return last;
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, 500 * Math.pow(2, i)));
  }
  return last;
}

// ------------------------------------------------------------
// REGISTRATIONS SHEET = MIRROR OF KV
// KV is the source of truth. After any write to the Registrations key, the
// whole sheet is replaced with the current rows (debounced per request), so
// confirmations, cancellations, expired holds and cleanups always show up, and
// phone numbers are written as text. Columns the admin added by hand are kept,
// matched by CandidateNumber.
// ------------------------------------------------------------
const MIRROR_DEBOUNCE_MS = 250;
const REG_COLUMN_ORDER = [
  "CandidateNumber", "Name", "Phone", "School", "Session", "MainTime",
  "SpeakingTime", "ExamType", "Confirmed", "Timestamp",
];
// Old sync artefacts and lowercase mirrors that must not show as columns.
const REG_HIDDEN_KEYS = [
  "data", "PhoneText", "PendingSince", "LinkToken", "TgChats", "Fresh", "Before", "NoSeat", "speakingtime", "maintime",
  "candidatenumber", "phone", "name", "session", "examtype", "school",
  "confirmed", "timestamp",
];

function formatPhoneForSheet(v) {
  const d = String(v == null ? "" : v).replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("998")) {
    return "+998 " + d.slice(3, 5) + " " + d.slice(5, 8) + " " + d.slice(8, 10) + " " + d.slice(10, 12);
  }
  if (d.length === 9) {
    return "+998 " + d.slice(0, 2) + " " + d.slice(2, 5) + " " + d.slice(5, 7) + " " + d.slice(7, 9);
  }
  return String(v == null ? "" : v);
}

function buildRegistrationsTable(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const hidden = new Set(REG_HIDDEN_KEYS.map((k) => k.toLowerCase()));
  const known = new Set(REG_COLUMN_ORDER.map((k) => k.toLowerCase()));
  const extra = [];
  for (const r of list) {
    if (!r || typeof r !== "object") continue;
    for (const k of Object.keys(r)) {
      const lk = k.toLowerCase();
      if (hidden.has(lk) || known.has(lk)) continue;
      if (!extra.some((e) => e.toLowerCase() === lk)) extra.push(k);
    }
  }
  extra.sort();
  const headers = REG_COLUMN_ORDER.concat(extra);
  const values = list
    .filter((r) => r && typeof r === "object")
    .map((r) => headers.map((h) => {
      let v = r[h];
      if (v === undefined) v = r[h.toLowerCase()];
      if (h === "Phone") return formatPhoneForSheet(r.Phone || r.phone);
      if (h === "Confirmed") return r.Confirmed === true ? "Yes" : "Pending";
      if (v === undefined || v === null) return "";
      if (typeof v === "object") return JSON.stringify(v);
      return v;
    }));
  return { headers, rows: values };
}

// The Results sheet shows each candidate's phone for the staff. It exists only there: rows
// read back lose it at once, so no list of results kept here ever carries a phone number.
const RESULT_TEXT_COLUMNS = ["CandidateNumber", "Phone"];
function resultForSheet(record, phone) {
  const shown = formatPhoneForSheet(normPhone9(phone) || "");
  return shown ? Object.assign({}, record, { Phone: shown }) : record;
}
async function readResultsSheet(env, db, ctx, path) {
  const gas = await gasCall(env, { method: "GET", sheet: "Results", path: path || "" });
  if (!gas.ok || !Array.isArray(gas.body)) return gas;
  const bare = gas.body.filter((r) => r && r.CandidateNumber && r.TestID && !String(r.Phone || "").trim());
  const body = gas.body.map((r) => { const { Phone, phone, ...rest } = r || {}; return rest; });
  // Rows from before the column existed get their phone too, a few at a time.
  if (bare.length && ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil((async () => {
      const dir = await candidateDirectory(db);
      const todo = bare.filter((r) => (dir[String(r.CandidateNumber).trim()] || {}).phone).slice(-8);
      for (const r of todo) {
        const cn = String(r.CandidateNumber).trim();
        await gasCall(env, {
          method: "UPSERT", sheet: "Results",
          body: { match: ["CandidateNumber", "TestID"], textColumns: RESULT_TEXT_COLUMNS, data: resultForSheet({ CandidateNumber: cn, TestID: r.TestID }, dir[cn].phone) },
        });
      }
    })().catch((e) => console.error("Phones not added to the Results sheet", String(e))));
  }
  return Object.assign({}, gas, { body });
}

async function syncRegistrationsMirror(env, rows, version) {
  const table = buildRegistrationsTable(rows);
  return gasCallWithRetry(env, {
    method: "REPLACE",
    sheet: "Registrations",
    body: {
      headers: table.headers,
      rows: table.rows,
      textColumns: ["CandidateNumber", "Phone"],
      keyColumn: "CandidateNumber",
      dropColumns: REG_HIDDEN_KEYS,
      version: version || Date.now(),
    },
  });
}

// ----------------------------------------------------
// ROSTER: one copy of the lists that must never be stale
// KV shows a write at once where it was made and up to a minute later everywhere
// else. A booking from a phone was therefore missing on the website for a minute,
// and a booking made on the website in that minute was saved over it. These keys
// live in one Durable Object instead; KV keeps a copy as a backup.
// Value: the fields that identify a row, or null for a plain {key: value} object.
// ----------------------------------------------------
const STRONG_KEYS = {
  Registrations: ["CandidateNumber"], Results: ["CandidateNumber", "TestID"],
  TestHistory: null, TestAssignments: null, LiveResults: null, TelegramUsers: null, CandidateLedger: null,
  SiteMarks: null, MoveNotices: null, TimetableMark: null,
};
const GATE_MS = 15 * 60 * 1000, GATE_ONE = 8, GATE_ALL = 400;
const PART = 400000; // characters; one stored value may hold 2 MB

function rowsById(key, raw) {
  const out = new Map();
  let v = null;
  try { v = JSON.parse(raw); } catch (e) {}
  if (!v || typeof v !== "object") return out;
  const fields = STRONG_KEYS[key];
  if (!fields) { for (const k of Object.keys(v)) out.set(k, v[k]); return out; }
  if (!Array.isArray(v)) return out;
  for (const r of v) {
    const id = fields.map((x) => String((r && (r[x] !== undefined ? r[x] : r[x.toLowerCase()])) || "").trim()).join("|");
    let k = id;
    for (let n = 2; out.has(k); n++) k = id + "#" + n;
    out.set(k, r);
  }
  return out;
}

// Someone wrote `mine` after reading `seen` (every copy that request read) and saving
// `wrote`, while the list became `now`. Only what they changed is applied to `now`.
function mergeLists(key, seen, wrote, mine, now) {
  const reads = seen.map((raw) => rowsById(key, raw)), own = wrote.map((raw) => rowsById(key, raw)), bases = reads.concat(own), m = rowsById(key, mine), cur = rowsById(key, now);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const plain = (o) => o && typeof o === "object" && !Array.isArray(o);
  const out = new Map();
  for (const [id, c] of cur) {
    if (!m.has(id)) { if (!reads.every((b) => b.has(id)) && !own.some((b) => b.has(id))) out.set(id, c); continue; } // removed by them, or never seen
    const v = m.get(id), was = bases.filter((b) => b.has(id)).map((b) => b.get(id));
    if (was.some((b) => same(b, v))) { out.set(id, c); continue; } // they did not touch it
    if (!plain(v) || !plain(c) || !was.length) { out.set(id, v); continue; }
    const row = Object.assign({}, c);
    for (const k of new Set([...Object.keys(v), ...was.flatMap(Object.keys)])) {
      if (was.some((b) => same(b[k], v[k]))) continue;
      if (v[k] === undefined) delete row[k]; else row[k] = v[k];
    }
    out.set(id, row);
  }
  for (const [id, v] of m) {
    if (cur.has(id)) continue;
    const was = bases.filter((b) => b.has(id)).map((b) => b.get(id));
    if (!was.length || !was.some((b) => same(b, v))) out.set(id, v); // new, or changed while someone removed it
  }
  return JSON.stringify(STRONG_KEYS[key] ? [...out.values()] : Object.fromEntries(out));
}

export class Roster {
  constructor(state, env) { this.state = state; this.env = env; this.mem = {}; }
  async read(key) {
    if (key in this.mem) return this.mem[key];
    const st = this.state.storage, n = await st.get("n:" + key);
    let raw;
    if (n === undefined) { // first use: take over what KV has
      raw = await this.env.MOCK_DB.get(key);
      if (raw != null) await this.write(key, raw);
      else raw = null;
    } else {
      const keys = Array.from({ length: n }, (_, i) => "v:" + key + ":" + i), parts = n ? await st.get(keys) : new Map();
      raw = n ? keys.map((k) => parts.get(k)).join("") : null;
    }
    return (this.mem[key] = raw);
  }
  async write(key, raw, changed) {
    const st = this.state.storage, was = (await st.get("n:" + key)) || 0, all = {};
    let n = 0;
    if (raw !== null) for (let i = 0; i === 0 || i < raw.length; i += PART) all["v:" + key + ":" + n++] = raw.slice(i, i + PART);
    all["n:" + key] = n;
    if (changed) all["dirty:" + key] = 1; // the KV copy is behind
    await st.put(all);
    if (was > n) await st.delete(Array.from({ length: was - n }, (_, i) => "v:" + key + ":" + (n + i)));
    this.mem[key] = raw;
  }
  // One request at a time: reading, merging and writing can't interleave.
  fetch(request) {
    return this.state.blockConcurrencyWhile(async () => {
      try {
        const { op, key, value, seen, wrote = [], miss, guard } = await request.json();
        if (op.startsWith("paper")) return new Response(JSON.stringify({ value: await this.paper(op, key, value) }));
        if (op === "gate") return new Response(JSON.stringify({ value: await this.gate(key, !!miss) }));
        if (op === "due") return new Response(JSON.stringify({ value: this.due(key, Number(value) || 0) }));
        if (op === "adminTry" || op === "adminOk") return new Response(JSON.stringify({ value: await this.adminGate(key, op === "adminOk") }));
        if (!(key in STRONG_KEYS)) return new Response("{}", { status: 400 });
        let now = await this.read(key);
        if (op !== "get") {
          let next = op === "delete" ? null : value;
          if (op === "put" && now !== null && seen && seen.length && !(seen.length === 1 && seen[0] === now)) next = mergeLists(key, seen, wrote, value, now);
          const full = guard && op === "put" ? seatTaken(next, now, guard) : "";
          if (full) return new Response(JSON.stringify({ value: now, full }));
          if (next !== now) {
            await this.write(key, next, true);
            now = next;
            if (!(await this.state.storage.getAlarm())) await this.state.storage.setAlarm(Date.now() + 30000);
          }
        }
        return new Response(JSON.stringify({ value: now }));
      } catch (e) {
        console.error("Roster failed", String(e));
        return new Response(JSON.stringify({ error: String(e) }), { status: 500 });
      }
    });
  }
  // ---- hand-ins (see RESULT FILES): p: the marks, answers and essays; w: who has which;
  // d: still to be copied to Drive. key = "<number>:<test>:<attempt>".
  async paper(op, key, value) {
    const st = this.state.storage;
    if (op === "paperPut") { await st.put({ ["p:" + key]: value, ["w:" + key]: value.at, ["d:" + key]: value.at }); return true; }
    if (op === "paperGet") return (await st.get("p:" + key)) || null;
    if (op === "paperDone") { await st.delete("d:" + key); return true; }
    if (op === "paperWaiting") return [...(await st.list({ prefix: "d:" }))].map(([k, at]) => ({ key: k.slice(2), at }));
    // the hand-ins of these numbers, newest first
    const out = [];
    for (const cn of [].concat(value || [])) for (const [k, at] of await st.list({ prefix: "w:" + cn + ":" })) out.push({ key: k.slice(2), cn, testId: k.slice(2).split(":")[1], at });
    return out.sort((a, b) => b.at - a.at);
  }
  // Has it been this long since the last time? Kept in memory only, so asking costs no write.
  due(key, ms) {
    const t = (this.times = this.times || {}), now = Date.now();
    if (t[key] && now - t[key] < ms) return false;
    t[key] = now;
    return true;
  }
  // Wrong guesses on the results page, per candidate number and in all. true = wait.
  async gate(key, miss) {
    const now = Date.now(), all = (await this.state.storage.get("gate")) || {};
    for (const k in all) { all[k] = all[k].filter((t) => now - t < GATE_MS); if (!all[k].length) delete all[k]; }
    const n = (all[key] || []).length, total = Object.values(all).reduce((a, l) => a + l.length, 0);
    if (n >= GATE_ONE || total >= GATE_ALL) return true;
    if (miss) { (all[key] = all[key] || []).push(now); await this.state.storage.put("gate", all); }
    return false;
  }
  // Admin password guesses: 5 in 15 minutes from one address, 200 from everywhere. true = wait.
  async adminGate(key, right) {
    const now = Date.now(), all = (await this.state.storage.get("gate:admin")) || {};
    for (const k in all) { all[k] = all[k].filter((t) => now - t < GATE_MS); if (!all[k].length) delete all[k]; }
    if (right) delete all[key];
    else {
      if ((all[key] || []).length >= 5 || Object.values(all).reduce((a, l) => a + l.length, 0) >= 200) return true;
      (all[key] = all[key] || []).push(now);
    }
    await this.state.storage.put("gate:admin", all);
    return false;
  }
  // The KV copy, half a minute later: KV takes one write a second per key, and marking saves often.
  async alarm() {
    for (const k of (await this.state.storage.list({ prefix: "dirty:" })).keys()) {
      const key = k.slice(6), raw = await this.read(key);
      // Cleared first: a change that arrives during the copy marks the list again.
      await this.state.storage.delete(k);
      try { if (raw === null) await this.env.MOCK_DB.delete(key); else await this.env.MOCK_DB.put(key, raw); }
      catch (e) { await this.state.storage.put(k, 1); throw e; } // the alarm is run again
    }
  }
}

async function askRosterAll(env, body) {
  const res = await env.ROSTER.get(env.ROSTER.idFromName("main")).fetch("https://roster/", { method: "POST", body: JSON.stringify(body) });
  if (!res.ok) throw new Error("Roster answered " + res.status);
  return res.json();
}
async function askRoster(env, body) { return (await askRosterAll(env, body)).value; }

// Asked inside the store, on the list as it is about to be saved: does this candidate's
// new session or speaking time still have room? Whoever arrives second is refused, and
// nothing is written. A time the candidate already had is never taken away.
// guard: { cn, main, speak }: how many people a session and a speaking time hold.
function seatTaken(next, now, guard) {
  const list = (raw) => { try { const l = JSON.parse(raw); return Array.isArray(l) ? l : []; } catch (e) { return []; } };
  const rows = list(next), row = rows.find((r) => cnOf(r) === guard.cn), was = list(now).find((r) => cnOf(r) === guard.cn);
  if (!row) return "";
  const others = rows.filter((r) => r !== row);
  const session = (r) => (r ? plainLabel(r.Session || r.session) : ""), speak = (r) => (r ? normalizeTimeLabel(r.SpeakingTime || r.speakingtime) || "" : "");
  if (guard.main && session(row) && session(row) !== session(was) && others.filter((r) => session(r) === session(row)).length >= guard.main) return "SESSION_FULL";
  if (guard.speak && speak(row) && speak(row) !== speak(was) && others.filter((r) => r.NoSeat !== "session" && speak(r) === speak(row)).length >= guard.speak) return "SPEAKING_SLOT_FULL";
  return "";
}
function plainLabel(v) { return String(v || "").replace(/ \(est\.\)$/, "").trim(); }
function seatGuard(settings, row) {
  if (String((settings && settings.registration_mode) || "").trim() === "regular") return null;
  let sessions = settings && settings.session_config;
  try { if (typeof sessions === "string") sessions = JSON.parse(sessions); } catch (e) { return null; }
  if (!Array.isArray(sessions) || !sessions.length) return null;
  const s = sessions.find((x) => String(x.label).trim() === plainLabel(row.Session));
  return { cn: cnOf(row), main: s ? Number(s.mainSeats) || Number(s.maxSeats) || 10 : 0, speak: speakingSlotTeachers(sessions) || 0 };
}

// Wrap the KV binding so every put of "Registrations" schedules one mirror
// sync for this request, carrying the exact snapshot that was written.
function withRegistrationMirror(env, ctx) {
  if (!env || !env.MOCK_DB || env.__mirrorWrapped) return env;
  const raw = env.MOCK_DB;
  let latest = null;
  let scheduled = false;
  const wrapped = Object.assign({}, env, { __mirrorWrapped: true });
  function queue(value) {
    latest = { json: String(value), version: Date.now() };
    if (scheduled) return;
    scheduled = true;
    const job = (async () => {
      await new Promise((r) => setTimeout(r, MIRROR_DEBOUNCE_MS));
      scheduled = false;
      const snap = latest;
      let rows = [];
      try { rows = JSON.parse(snap.json); } catch (e) {}
      await syncRegistrationsMirror(wrapped, rows, snap.version);
    })();
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(job);
  }
  const seen = {}, wrote = {}; // the copies of each strong key this request has read, and saved
  const note = (list, key, raw) => { if (!(list[key] = list[key] || []).includes(String(raw))) list[key].push(String(raw)); }; // "null": it was empty
  const strong = (key) => !!raw && !!env.ROSTER && key in STRONG_KEYS;
  wrapped.MOCK_DB = new Proxy(raw, {
    get(target, prop) {
      if (prop === "get") {
        return async function (key, type) {
          if (!strong(key)) return target.get(key, type);
          let v;
          try { v = await askRoster(env, { op: "get", key }); }
          catch (e) { console.error("Reading the KV copy instead", String(e)); v = await target.get(key); }
          note(seen, key, v);
          return v === null ? null : type === "json" || (type && type.type === "json") ? JSON.parse(v) : v;
        };
      }
      if (prop === "delete") {
        return async function (key) {
          if (!strong(key)) return target.delete(key);
          await askRoster(env, { op: "delete", key });
        };
      }
      if (prop === "put") {
        return async function (key, value, opts) {
          if (strong(key)) {
            const guard = (opts && opts.guard) || undefined;
            const { value: kept, full } = await askRosterAll(env, { op: "put", key, value: String(value), seen: seen[key] || [], wrote: wrote[key] || [], guard });
            if (full) return full;
            note(wrote, key, String(value));
            if (key === "Registrations") queue(kept);
            return guard ? "" : undefined; // "": there was room
          }
          const res = await target.put(key, value, opts && opts.guard !== undefined ? undefined : opts);
          if (key === "Registrations") queue(value);
          return res;
        };
      }
      const v = target[prop];
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  return wrapped;
}

// A registration exists only as a temporary hold until the candidate follows
// the Telegram bot link. An unconfirmed hold expires and is removed, so nobody
// stays registered without the bot.
const PENDING_HOLD_MINUTES = 45;

// Candidate numbers are issued by this system; the length is defined once and
// used for generating, validating and parsing them.
const CANDIDATE_NUMBER_LENGTH = 6;
const CANDIDATE_NUMBER_RE = new RegExp("^\\d{" + CANDIDATE_NUMBER_LENGTH + "}$");

// Private Telegram link code issued with each registration ("k" + 20 chars).
// Only this code may link a chat to an already confirmed registration.
const LINK_TOKEN_RE = /^k[A-Za-z0-9]{20}$/;
function newLinkToken() {
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = new Uint8Array(20);
  crypto.getRandomValues(bytes);
  let out = "k";
  for (let i = 0; i < bytes.length; i++) out += abc[bytes[i] % abc.length];
  return out;
}
function isCandidateNumber(value) {
  return CANDIDATE_NUMBER_RE.test(String(value == null ? "" : value).trim());
}

export default {
  async fetch(request, env, ctx) {
    env = withRegistrationMirror(env, ctx);
    const url = new URL(request.url);
    if (env.__mirrorWrapped) env.__origin = url.origin;
    if (await signedIn(request, env)) ADMINS.add(request);

    // CORS preflight
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
          "Access-Control-Allow-Headers":
            "Content-Type, X-Candidate-Name, X-Candidate-Number, Authorization",
        },
      });
    }

    // Telegram bot webhook
    if (url.pathname === "/bot" || url.pathname === "//bot" || url.pathname.endsWith("/bot")) {
      if (request.method !== "POST") return new Response("OK", { status: 200 });
      // Read the update before answering: after "OK" Telegram forgets it.
      let update = null;
      try { update = await request.json(); } catch (e) { return new Response("OK", { status: 200 }); }
      // Only Telegram knows the secret, so nobody else can post updates "from"
      // an admin or with somebody else's phone number.
      const verdict = await checkWebhookCall(request, env, url.origin);
      if (verdict === "refuse") return new Response("Forbidden", { status: 403 });
      if (verdict === "retry") return new Response("Webhook renewed, send again", { status: 503 });
      ctx.waitUntil(handleBotAsync(update, env));
      ctx.waitUntil(ensureBotSetup(env, url.origin));
      return new Response("OK", { status: 200 });
    }

    // Route /api/* to handler
    if (url.pathname.startsWith("/api")) {
      return handleApi(request, env, url, ctx);
    }

    // The admin console lives on the hash route; a typed /admin goes there.
    if (url.pathname === "/admin" || url.pathname === "/admin/") {
      return Response.redirect(url.origin + "/register#/admin", 302);
    }

    // Everything else → serve static file (index.html, style.css, app.js)
    // SAFETY CHECK: Prevent the "Cannot read properties of undefined (reading 'fetch')" crash
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    
    return new Response("Not Found", { status: 404 });
  },

  async scheduled(event, env, ctx) {
    env = withRegistrationMirror(env, ctx);
    ctx.waitUntil(handleScheduled(env, ctx));
    ctx.waitUntil(backupOfTheDay(env));
    ctx.waitUntil(copyWaiting(env).catch((e) => console.error("Drive copies not made", String(e))));
  },
};

async function handleApi(request, env, url, ctx) {
  const subPath = url.pathname.slice("/api".length);
  const qsParams = Object.fromEntries(url.searchParams.entries());

  if (!ALLOWED_PATH.test(subPath)) {
    return new Response(
      JSON.stringify({ error: "Path not allowed: " + subPath }),
      {
        status: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  const signin = /^\/admin\/(login|logout|session)$/.exec(subPath);
  if (signin) return handleAdminSignin(request, env, signin[1]);

  // Admin-only security check
  const isSettingsMod = subPath.startsWith("/Key/") && request.method !== "GET";
  const isSettingsSheetMod =
    request.method !== "GET" && qsParams.sheet === "Settings";
  const isResultsMod =
    request.method !== "GET" && qsParams.sheet === "Results";
  const isSeatsMod =
    ["POST", "PATCH", "DELETE"].includes(request.method) &&
    qsParams.sheet === "Seats";
  const isAdminRoute = subPath.startsWith("/admin/");
  // Full roster / results dumps carry names, phones and score files: never
  // public. One lookup stays open: the registration page checking its own row,
  // which needs the phone and the exact name (see the Registrations GET).
  const isPrivateRead =
    request.method === "GET" &&
    (qsParams.sheet === "Results" ||
      (qsParams.sheet === "Registrations" && (subPath !== "/search" || !(qsParams.Phone || qsParams.phone))));

  if (
    isSettingsMod ||
    isSettingsSheetMod ||
    isResultsMod ||
    isSeatsMod ||
    isAdminRoute ||
    isPrivateRead
  ) {
    if (!isAdminRequest(request, env)) {
      return new Response(
        JSON.stringify({ error: "Unauthorized: Admin access required" }),
        {
          status: 403,
          headers: {
            "Content-Type": "application/json",
            "X-Sign-In": "admin",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }
  }

  // ----------------------------------------------------------
  // ADMIN ROUTES — bot stats, broadcast, retry, preview
  // ----------------------------------------------------------
  if (isAdminRoute) {
    return handleAdminRoute(request, env, url, subPath, qsParams, ctx);
  }

  // Extract body for POST/PUT/PATCH
  let parsedBody = null;
  if (["POST", "PUT", "PATCH"].includes(request.method)) {
    try {
      parsedBody = await request.clone().json();
    } catch (e) {}
  }

  if (subPath === "/change-speaking-slot" && request.method === "POST") {
    return handleChangeSpeakingSlot(request, env, parsedBody, ctx);
  }

  // POST /results/submit — band scores sent by the test pages (combination.html).
  // Public on purpose (test PCs have no admin login); it only ever writes the
  // Listening/Reading columns of one CandidateNumber + TestID row.
  if (subPath === "/results/submit" && request.method === "POST") {
    return handleResultSubmit(env, parsedBody, ctx);
  }

  // POST /results/view — one candidate's own results, for the page at /results.
  if (subPath === "/results/view" && request.method === "POST") {
    return handleResultView(env, parsedBody, ctx);
  }

  // POST /results/report: the answers and the writing, for the teacher's file in Drive.
  if (subPath === "/results/report" && request.method === "POST") return handleResultReport(env, parsedBody, ctx);

  // POST /tests/key — answer key for one module of a platform test, handed to the
  // test page only when the student submits (the page itself never contains it).
  // Keys live in KV under "testkey:<testId>" and are uploaded by the teacher with
  // scripts/upload-test-keys.mjs; they are never part of the public site.
  if (subPath === "/tests/key" && request.method === "POST") {
    return handleTestKey(env, parsedBody);
  }

  // GET /tests/candidates — lets a test PC tell a registered number from a mistyped
  // one while it has no internet (see WHO MAY SIT A TEST).
  if (subPath === "/tests/candidates" && request.method === "GET") {
    if (!env.MOCK_DB) return jsonResp({ ok: false, error: "DB not bound" }, 500);
    return jsonResp({ ok: true, at: new Date().toISOString(), tags: await candidateTags(env.MOCK_DB) }, 200);
  }

  // POST /tests/assign — which platform test this candidate sits next: never one
  // they have already taken while unseen tests remain (see CANDIDATE HISTORY).
  if (subPath === "/tests/assign" && request.method === "POST") {
    return handleTestAssign(env, parsedBody);
  }

  // /tg/* — the registration app inside Telegram (public/mini.html).
  if (subPath.startsWith("/tg/")) {
    if (!env.MOCK_DB) return jsonResp({ ok: false, error: "DB not bound" }, 500);
    return handleTgApi(request, env, subPath, parsedBody, ctx);
  }

  // /account/* — people signed in through the bot (see ACCOUNTS).
  if (subPath.startsWith("/teacher/")) return handleTeacherApi(request, env, url, subPath, parsedBody, ctx);
  if (subPath.startsWith("/account/")) return handleAccountApi(request, env, url, subPath, parsedBody, ctx);

  // GET /telegram-status?Phone=...&cn=... — is this registration confirmed in
  // the bot yet? The success page polls this while the student follows the link.
  // Both the candidate number AND the phone must match the same row: the pair is
  // the same proof the bot demands before it releases results, so a phone alone
  // must never reveal a candidate number.
  if (subPath === "/telegram-status" && request.method === "GET") {
    const db = env.MOCK_DB;
    const cn = String(qsParams.cn || "").trim();
    const phone = normPhone9(qsParams.Phone || qsParams.phone);
    if (!db) return jsonResp({ linked: false, error: "DB not bound" }, 500);
    if (!cn || !phone) {
      return jsonResp({ ok: false, error: "candidate number and phone required" }, 400);
    }
    // An expired hold is not a registration any more.
    await purgeExpiredPending(db);
    let regs = (await db.get("Registrations", "json")) || [];
    if (!Array.isArray(regs)) regs = [];
    regs = regs.map(correctRegistration);
    const row = regs.find((r) => {
      const rCN = String(r.CandidateNumber || r.candidatenumber || "").trim();
      return rCN === cn && normPhone9(r.Phone || r.phone) === phone;
    });
    if (!row) return jsonResp({ ok: true, linked: false, confirmed: false, candidateNumber: "" }, 200);
    const users = (await db.get("TelegramUsers", "json")) || {};
    const linked = regChats(users, row).length > 0;
    return jsonResp({
      ok: true,
      linked: !!linked,
      confirmed: row.Confirmed === true,
      candidateNumber: String(row.CandidateNumber || row.candidatenumber || ""),
    }, 200);
  }

  // ----------------------------------------------------------
  // ALL THREE SHEETS served from Cloudflare KV Edge Database
  // ----------------------------------------------------------
  if (
    qsParams.sheet === "Seats" ||
    qsParams.sheet === "Settings" ||
    qsParams.sheet === "Registrations" ||
    qsParams.sheet === "Results"
  ) {
    try {
      return await handleKV(request, env, subPath, qsParams, parsedBody, ctx);
    } catch (dbErr) {
      return new Response(
        JSON.stringify({ error: "Database operation failed: " + dbErr.message }),
        {
          status: 500,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        }
      );
    }
  }

  // Anything else used to be tunnelled straight to Google Apps Script with no
  // checks; with no sheet name the script fell back to the Registrations sheet,
  // so the whole roster could be read or deleted by anyone. Unknown sheets are
  // now refused.
  return new Response(
    JSON.stringify({ error: "Unknown sheet: " + String(qsParams.sheet || "(none)") }),
    {
      status: 400,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
}

// ----------------------------------------------------
// RESULTS SUBMIT (from the test pages)
// ----------------------------------------------------
function cleanBandScore(v) {
  const s = String(v == null ? "" : v).trim().replace(",", ".");
  if (s === "" || s === "-") return "-";
  const n = Number(s.replace(/^below\s+/i, ""));
  if (!Number.isFinite(n) || n < 0 || n > 9 || Math.round(n * 2) !== n * 2) return null;
  return formatCommaScore(n.toFixed(1));
}

// Test pages opened before the update still ask for the key. Nobody gets one after this moment.
const KEYS_CLOSE = Date.parse("2026-12-26T00:00:00+05:00");
async function handleTestKey(env, body) {
  if (Date.now() >= (env.__keysClose || KEYS_CLOSE)) return jsonResp({ ok: false, error: "GONE" }, 410);
  const b = body || {}, testId = String(b.testId || "").trim(), module = String(b.module || "").trim();
  if (!TEST_ID.test(testId) || !["listening", "reading"].includes(module)) return jsonResp({ ok: false, error: "BAD_REQUEST" }, 400);
  const k = await keyFor(env, testId, module, b.contentHash);
  if (!k) return jsonResp({ ok: false, error: "KEY_NOT_FOUND" }, 404);
  return k.other ? jsonResp({ ok: false, error: "CONTENT_MISMATCH" }, 409) : jsonResp({ ok: true, key: k.key }, 200);
}

// ------------------------------------------------------------
// MARKING (rules in marking.js)
// A test page sends what the candidate answered. The marks are worked out here and the key
// never leaves. Keys live in KV as "testkey:<testId>", and under the content they belong to as
// "testkey:<testId>@<module>@<hash>": a PC may hold an older copy of a test.
// ------------------------------------------------------------
const TEST_ID = /^[\w-]{1,80}$/;
async function keyFor(env, testId, module, wanted) {
  const keys = await env.MOCK_DB.get("testkey:" + testId, "json");
  if (!keys || !keys[module]) return null;
  const hash = String(wanted || ""), now = keys.contentHashes && keys.contentHashes[module], hints = (keys.hints && keys.hints[module]) || null;
  if (!now || !hash || hash === now) return { key: keys[module], hints };
  const older = /^\w{8,64}$/.test(hash) ? await env.MOCK_DB.get("testkey:" + testId + "@" + module + "@" + hash, "json") : null;
  return older && older.key ? { key: older.key, hints: older.hints || hints } : { key: keys[module], hints, other: true };
}

// What the page sent for one part: {answers: {"1": "..."}, types: {"1": "mcq"}, hash}.
function cleanSheet(v) {
  if (!v || typeof v !== "object" || !v.answers || typeof v.answers !== "object") return null;
  const answers = {}, types = {};
  for (let q = 1; q <= 40; q++) {
    if (typeof v.answers[q] === "string") answers[q] = v.answers[q].slice(0, 300);
    if (v.types && typeof v.types[q] === "string") types[q] = v.types[q];
  }
  return { answers, types, hash: String(v.hash || "") };
}
// null: there is no key for this test, so nothing can be marked yet.
async function markSheet(env, testId, module, sheet) {
  const k = await keyFor(env, testId, module, sheet.hash);
  if (!k) return null;
  const m = markModule(module, k.key, sheet.answers, k.hints);
  m.other = !!k.other;
  m.marks = m.rows.filter((x) => sheet.types[x.q]).map((x) => [x.q, sheet.types[x.q], x.ok ? 1 : x.user.trim() ? 0 : 2]);
  return m;
}
const sheetsOf = (b) => (b.Answers && typeof b.Answers === "object" ? { listening: cleanSheet(b.Answers.listening), reading: cleanSheet(b.Answers.reading) } : null);

// The day and time in Tashkent; a page that says neither gets the text it sent, as before.
function handedIn(iso, said) {
  const t = Date.parse(String(iso || ""));
  return t > Date.now() - 60 * 864e5 && t < Date.now() + 864e5
    ? new Date(t).toLocaleString("en-GB", { timeZone: "Asia/Tashkent", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" }).replace(" at ", ", ")
    : String(said || "").slice(0, 40);
}
// The site's own letters go into the file, so it looks the same without internet.
let reportFontNow = "";
async function reportFont(env) {
  if (reportFontNow || !env.ASSETS) return reportFontNow;
  try {
    const r = await env.ASSETS.fetch("https://assets.local/fonts/geist-variable.woff2");
    if (!r.ok) return "";
    const b = new Uint8Array(await r.arrayBuffer());
    let s = "";
    for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192));
    reportFontNow = btoa(s);
  } catch (e) { console.warn("The result file goes without its font", String(e)); }
  return reportFontNow;
}

// ------------------------------------------------------------
// RESULT FILES
// A hand-in (marks, answers, essays) is kept once, here, as plain data in its own store. The
// file is made from it whenever somebody asks: for the bot, the teacher's page and the account.
// That takes a moment, where asking Google Drive took many seconds. Drive still gets a copy of
// every file, after the test computer has its answer, and again every hour until it worked.
// Files from before this are still read from Drive.
// ------------------------------------------------------------
const PAPER_GIVE_UP_MS = 14 * 864e5;
async function askPapers(env, body) {
  const res = await env.ROSTER.get(env.ROSTER.idFromName("papers")).fetch("https://papers/", { method: "POST", body: JSON.stringify(body) });
  if (!res.ok) throw new Error("Papers answered " + res.status);
  return (await res.json()).value;
}
async function papersOf(env, cns) {
  if (!env.ROSTER || !cns.length) return [];
  try { return await askPapers(env, { op: "paperList", value: cns }); }
  catch (e) { console.error("Hand-ins not read", String(e)); return []; }
}
async function paperFile(env, key) {
  const p = await askPapers(env, { op: "paperGet", key });
  return p && { name: p.filename, paper: p, html: reportHtml(Object.assign({}, p, { font: await reportFont(env) })) };
}
async function copyToDrive(env, key, file, here = true) {
  const f = file || (await paperFile(env, key));
  if (f) {
    const p = f.paper, r = await gasCall(env, { attemptId: p.attempt, filename: p.filename, candidateNumber: p.cn, candidate: (p.first + " " + p.last).trim(), testID: p.testId, html: f.html }, env.RESULTS_UPLOAD_URL || DRIVE_RESULTS_URL);
    if (!r.ok || !r.body || r.body.ok !== true) return false;
  }
  if (here) await askPapers(env, { op: "paperDone", key });
  return true;
}
// Every hour: the copies that did not reach Drive.
async function copyWaiting(env) {
  if (!env.ROSTER) return;
  const now = Date.now(), list = (await askPapers(env, { op: "paperWaiting" })).filter((x) => now - x.at > 2 * 60_000).sort((a, b) => a.at - b.at);
  for (const x of list.slice(0, 10)) {
    if (now - x.at > PAPER_GIVE_UP_MS) { console.error("No Drive copy of hand-in, given up", x.key.split(":")[0]); await askPapers(env, { op: "paperDone", key: x.key }); continue; }
    if (!(await copyToDrive(env, x.key))) break; // Drive does not answer: next hour
  }
}

async function handleResultReport(env, body, ctx) {
  const b = body || {}, cn = String(b.CandidateNumber || "").trim(), testId = String(b.TestID || "").trim(), attempt = String(b.AttemptID || "").trim();
  const sheets = sheetsOf(b);
  if (!isCandidateNumber(cn) || !TEST_ID.test(testId) || !/^[\w-]{8,64}$/.test(attempt) || !sheets) return jsonResp({ ok: false, error: "BAD_REQUEST" }, 400);
  const got = {};
  for (const m of ["listening", "reading"]) if (sheets[m] && !(got[m] = await markSheet(env, testId, m, sheets[m]))) return jsonResp({ ok: false, error: "NO_KEY" }, 503);
  const w = b.Writing && typeof b.Writing === "object" ? b.Writing : {}, writing = {};
  for (const f of ["task1", "task2", "task1Question", "task2Question"]) if (typeof w[f] === "string") writing[f] = w[f].slice(0, 30000);
  const text = (v, d) => String(v || "").trim().replace(/\s+/g, " ").slice(0, 60) || d;
  // Without internet the test page only knows the number; the registration has the name.
  const kept = b.First ? "" : String(((await candidateDirectory(env.MOCK_DB))[cn] || {}).name || "").trim().replace(/\s+/g, " ");
  const first = text(b.First || kept.split(" ")[0], "Candidate"), last = text(b.Last || kept.split(" ").slice(1).join(" "), b.First || kept ? "" : cn);
  const stamp = new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 16).replace("T", "_").replace(":", "-");
  const filename = `IELTS_${cn}_${fileSafe(first)}_${fileSafe(last)}_L${got.listening ? got.listening.score : 0}_R${got.reading ? got.reading.score : 0}_${stamp}.html`;
  const part = (m) => m && { score: m.score, rows: m.rows };
  const paper = { cn, first, last, testId, attempt, filename, at: Date.now(), listening: part(got.listening), reading: part(got.reading), writing, when: handedIn(w.submittedAt, b.Timestamp) };
  const key = [cn, testId, attempt].join(":"), file = { name: filename, paper, html: reportHtml(Object.assign({}, paper, { font: await reportFont(env) })) };
  let stored = false;
  try { if (env.ROSTER) stored = (await askPapers(env, { op: "paperPut", key, value: paper })) === true; } catch (e) { console.error("Hand-in not kept here", String(e)); }
  const copy = copyToDrive(env, key, file, stored).catch((e) => { console.error("No Drive copy yet", String(e)); return false; });
  if (stored) { if (ctx && ctx.waitUntil) ctx.waitUntil(copy); else await copy; return jsonResp({ ok: true }, 200); }
  return (await copy) ? jsonResp({ ok: true }, 200) : jsonResp({ ok: false, error: "NOT_KEPT" }, 502); // Drive alone, as before
}

// ------------------------------------------------------------
// CANDIDATE HISTORY + TEST ASSIGNMENT
// A person is followed by phone, not by candidate number: a returning student
// gets a new number every test cycle, and CandidateLedger keeps old number ->
// phone. Everything below reads from three KV keys:
//   TestCatalog     [{id, title}] the platform tests, uploaded with the answer keys
//   TestHistory     {"<cn>|<testId>": row} every result ever recorded; the Results
//                   key mirrors the sheet and can shrink, this one only grows
//   TestAssignments {"<person>": [{testId, cn, at}]} tests handed out, so a test
//                   that was started but never submitted still counts as seen
// Rule: a random unseen test while any remain (neighbours in a room get different
// tests); once the bank is used up, the one taken longest ago that is not among
// the last REPEAT_WINDOW tests; if the bank is too small for that, the oldest.
// ------------------------------------------------------------
const REPEAT_WINDOW = 10;
const ASSIGNMENT_REUSE_MS = 12 * 60 * 60 * 1000;

async function recordHistory(db, rows) {
  if (!Array.isArray(rows) || rows.length === 0) return;
  const hist = (await db.get("TestHistory", "json")) || {};
  let dirty = false;
  for (const r of rows) {
    const cn = String((r && r.CandidateNumber) || "").trim();
    if (!isCandidateNumber(cn)) continue;
    const testId = String(r.TestID || "").trim();
    const key = cn + "|" + testId;
    const prev = hist[key] || {};
    const next = Object.assign({}, prev);
    for (const f of ["Name", "Listening", "Reading", "Writing", "Speaking", "Overall", "Timestamp", "AttemptID", "At", "ListeningRaw", "ReadingRaw"]) {
      const v = r[f];
      if (v !== undefined && v !== null && String(v).trim() !== "") next[f] = String(v).slice(0, 120);
    }
    next.CandidateNumber = cn;
    next.TestID = testId;
    if (JSON.stringify(next) !== JSON.stringify(prev)) { hist[key] = next; dirty = true; }
  }
  if (dirty) await db.put("TestHistory", JSON.stringify(hist));
}

// Every result row known, history first, the live Results list on top of it.
async function allResultRows(db) {
  const hist = (await db.get("TestHistory", "json")) || {};
  let live = (await db.get("Results", "json")) || [];
  if (!Array.isArray(live)) live = [];
  const byKey = Object.assign({}, hist);
  for (const r of live) {
    const cn = String((r && r.CandidateNumber) || "").trim();
    if (!cn) continue;
    const key = cn + "|" + String(r.TestID || "").trim();
    byKey[key] = Object.assign({}, byKey[key] || {}, r);
  }
  return Object.values(byKey);
}

// candidate number -> {phone, name} from the current roster and the ledger.
async function candidateDirectory(db) {
  const dir = {};
  const ledger = (await db.get("CandidateLedger", "json")) || {};
  for (const cn in ledger) {
    const e = ledger[cn] || {};
    dir[cn] = { phone: normPhone9(e.p), name: String(e.n || "") };
  }
  let regs = (await db.get("Registrations", "json")) || [];
  if (!Array.isArray(regs)) regs = [];
  for (const r of regs) {
    const cn = String((r && (r.CandidateNumber || r.candidatenumber)) || "").trim();
    if (!cn) continue;
    dir[cn] = { phone: normPhone9(r.Phone || r.phone), name: String(r.Name || r.name || "") };
  }
  return dir;
}

function personKeyFor(dir, cn) {
  const e = dir[cn];
  return e && e.phone ? "p:" + e.phone : "c:" + cn;
}

function cnsOfPerson(dir, person, cn) {
  if (person.startsWith("c:")) return [cn];
  const phone = person.slice(2);
  return Object.keys(dir).filter((k) => dir[k].phone === phone);
}

function rowTime(r) {
  const s = String((r && r.Timestamp) || ""), at = Date.parse(String((r && r.At) || ""));
  if (Number.isFinite(at)) return at;
  // A Windows PC set to Russian or Uzbek writes 22.12.2026, 23:47:10. No zone means
  // the clock of that PC, which is Tashkent time.
  const d = /^(\d{1,2})\.(\d{1,2})\.(\d{4}),?\s+(\d{1,2}):(\d{2})/.exec(s);
  const t = d ? Date.UTC(+d[3], d[2] - 1, +d[1], +d[4], +d[5]) - UZT_OFFSET_MS : /Z$|GMT|UTC|[+-]\d{2}:?\d{2}$/.test(s) ? Date.parse(s) : Date.parse(s + " UTC") - UZT_OFFSET_MS;
  return Number.isFinite(t) ? t : 0;
}

async function loadCatalog(db) {
  const c = (await db.get("TestCatalog", "json")) || [];
  return Array.isArray(c) ? c.filter((t) => t && /^[\w-]{1,80}$/.test(String(t.id || ""))) : [];
}

// The tests one person has seen: [{testId, at}], one entry per test, latest time.
function seenTests(rows, assignments) {
  const last = {};
  const note = (id, at) => { if (id && (!(id in last) || at > last[id])) last[id] = at; };
  for (const r of rows) note(String(r.TestID || "").trim(), rowTime(r));
  for (const a of assignments) note(a.testId, Number(a.at) || 0);
  return Object.keys(last).map((id) => ({ testId: id, at: last[id] })).sort((a, b) => a.at - b.at);
}

function pickTest(catalog, seen, window) {
  const ids = catalog.map((t) => String(t.id));
  const seenIds = new Set(seen.map((s) => s.testId));
  const unseen = ids.filter((id) => !seenIds.has(id));
  if (unseen.length > 0) {
    const r = new Uint32Array(1);
    crypto.getRandomValues(r);
    return { testId: unseen[r[0] % unseen.length], repeat: false };
  }
  const recent = new Set(seen.slice(-window).map((s) => s.testId));
  const order = seen.filter((s) => ids.includes(s.testId)); // oldest first
  const allowed = order.find((s) => !recent.has(s.testId));
  if (allowed) return { testId: allowed.testId, repeat: true };
  return { testId: order.length ? order[0].testId : ids[0], repeat: true, windowTooLarge: true };
}

async function repeatWindow(db) {
  try {
    const settings = (await db.get("Settings", "json")) || {};
    const n = Number(settings.test_repeat_window);
    if (Number.isInteger(n) && n >= 1 && n <= 100) return n;
  } catch (e) {}
  return REPEAT_WINDOW;
}

// ------------------------------------------------------------
// WHO MAY SIT A TEST
// Only a number that is registered now. Old numbers stay in CandidateLedger for the
// history and for late results, but they don't open a test any more.
async function registeredNumbers(db) {
  const regs = (await db.get("Registrations", "json")) || [];
  // A seat that is only held isn't a registration; one that is being changed (Before) still is.
  return (Array.isArray(regs) ? regs : []).filter((r) => r && (r.Confirmed === true || r.Before))
    .map((r) => String(r.CandidateNumber || r.candidatenumber || "").trim()).filter(isCandidateNumber);
}

// This list is public, so it never holds the numbers themselves: only 14 bits of each
// one's hash. Dozens of numbers share every tag, so nobody can read the real ones out of
// it, and still fewer than 1 in 100 wrong numbers get past a PC that has no internet.
// platform/src/roster.js makes the same tag. Sorted, so the order says nothing either.
async function numberTag(cn) {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("mock-candidate:" + cn)));
  return ((h[0] << 8) | h[1]) >> 2;
}
async function candidateTags(db) {
  return (await Promise.all((await registeredNumbers(db)).map(numberTag))).sort((a, b) => a - b);
}

async function handleTestAssign(env, body) {
  const db = env.MOCK_DB;
  const b = body || {};
  const cn = String(b.candidateNumber || b.CandidateNumber || "").trim();
  if (!isCandidateNumber(cn)) return jsonResp({ ok: false, error: "INVALID_CANDIDATE_NUMBER" }, 400);
  if (!(await registeredNumbers(db)).includes(cn)) return jsonResp({ ok: false, error: "NOT_REGISTERED" }, 403);
  const catalog = await loadCatalog(db);
  if (catalog.length === 0) return jsonResp({ ok: false, error: "NO_TESTS_PUBLISHED" }, 503);
  const titles = Object.fromEntries(catalog.map((t) => [String(t.id), String(t.title || t.id)]));

  const dir = await candidateDirectory(db);
  const person = personKeyFor(dir, cn);
  const cns = new Set(cnsOfPerson(dir, person, cn));
  const rows = (await allResultRows(db)).filter((r) => cns.has(String(r.CandidateNumber || "").trim()));
  const all = (await db.get("TestAssignments", "json")) || {};
  const mine = Array.isArray(all[person]) ? all[person] : [];

  // A reload, or a second PC for the same number, gets the same test back until
  // this number has a result for it.
  const now = Date.now();
  const open = mine.slice().reverse().find((a) =>
    a.cn === cn && now - Number(a.at) < ASSIGNMENT_REUSE_MS && titles[a.testId] && !a.done &&
    (a.live || !rows.some((r) => String(r.CandidateNumber).trim() === cn && String(r.TestID) === a.testId)));
  // The test page greets the candidate by the registered name.
  const name = (dir[cn] && dir[cn].name) || "";
  if (open) {
    return jsonResp({ ok: true, testId: open.testId, title: titles[open.testId], reused: true, known: !!dir[cn], name }, 200);
  }

  const window = await repeatWindow(db);
  const seen = seenTests(rows, mine);
  const pick = pickTest(catalog, seen, window);
  mine.push({ testId: pick.testId, cn, at: now });
  all[person] = mine.slice(-200);
  await db.put("TestAssignments", JSON.stringify(all));
  return jsonResp({
    ok: true,
    testId: pick.testId,
    title: titles[pick.testId],
    repeat: pick.repeat,
    windowTooLarge: !!pick.windowTooLarge,
    taken: seen.length,
    bank: catalog.length,
    known: !!dir[cn],
    name,
  }, 200);
}

const SCORE_FIELDS = ["Listening", "Reading", "Writing", "Speaking", "Overall"];

function scoreNum(v) {
  const n = Number(String(v == null ? "" : v).replace(",", ".").replace(/^below\s+/i, ""));
  return Number.isFinite(n) && n > 0 && n <= 9 ? n : null;
}

// The overall band: the mean of the four parts to the nearest half, a quarter and three quarters up.
function overallOf(e) {
  const four = ["listening", "reading", "writing", "speaking"].map((k) => scoreNum(e[k]));
  return four.includes(null) ? "-" : formatCommaScore((Math.round(four.reduce((a, b) => a + b, 0) / 4 * 2) / 2).toFixed(1));
}

function historyStats(rows) {
  const stats = { tests: rows.length };
  for (const f of SCORE_FIELDS) {
    const vals = rows.map((r) => scoreNum(r[f])).filter((n) => n !== null);
    stats[f] = vals.length
      ? { average: Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100, best: Math.max(...vals), latest: vals[vals.length - 1], count: vals.length }
      : null;
  }
  return stats;
}

function publicRow(r, titles) {
  const out = {
    candidateNumber: String(r.CandidateNumber || ""),
    testId: String(r.TestID || ""),
    test: titles[String(r.TestID || "")] || (r.TestID ? String(r.TestID) : "Earlier test"),
    date: String(r.Timestamp || ""),
  };
  for (const f of SCORE_FIELDS) out[f.toLowerCase()] = r[f] === undefined || r[f] === null || r[f] === "" ? "-" : String(r[f]);
  return out;
}

// Admin: every person, their numbers, tests taken (with scores), tests handed out
// but not yet submitted, and how many tests of the bank they have not seen.
async function candidatesOverview(env) {
  const db = env.MOCK_DB;
  const dir = await candidateDirectory(db);
  const catalog = await loadCatalog(db);
  const titles = Object.fromEntries(catalog.map((t) => [String(t.id), String(t.title || t.id)]));
  const rows = await allResultRows(db);
  const assigns = (await db.get("TestAssignments", "json")) || {};
  const people = {};
  const personOf = (cn) => personKeyFor(dir, cn);
  const ensure = (key, cn) => {
    if (!people[key]) people[key] = { phone: key.startsWith("p:") ? key.slice(2) : "", name: "", numbers: [], results: [], pending: [] };
    const p = people[key];
    if (cn && !p.numbers.includes(cn)) p.numbers.push(cn);
    if (!p.name && dir[cn] && dir[cn].name) p.name = dir[cn].name;
    return p;
  };
  for (const r of rows) {
    const cn = String(r.CandidateNumber || "").trim();
    if (!cn) continue;
    const p = ensure(personOf(cn), cn);
    if (!p.name && r.Name) p.name = String(r.Name);
    p.results.push(publicRow(r, titles));
  }
  for (const key in assigns) {
    for (const a of assigns[key] || []) {
      const p = ensure(key, a.cn);
      const done = p.results.some((r) => r.candidateNumber === a.cn && r.testId === a.testId);
      if (!done) p.pending.push({ candidateNumber: a.cn, testId: a.testId, test: titles[a.testId] || a.testId, assignedAt: new Date(Number(a.at)).toISOString() });
    }
  }
  const list = Object.values(people).map((p) => {
    p.results.sort((a, b) => (Date.parse(a.date) || 0) - (Date.parse(b.date) || 0));
    const seen = new Set(p.results.map((r) => r.testId).concat(p.pending.map((a) => a.testId)));
    p.testsLeft = catalog.filter((t) => !seen.has(String(t.id))).length;
    p.stats = historyStats(p.results.map((r) => ({ Listening: r.listening, Reading: r.reading, Writing: r.writing, Speaking: r.speaking, Overall: r.overall })));
    return p;
  }).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const perTest = catalog.map((t) => ({
    id: String(t.id),
    title: String(t.title || t.id),
    taken: list.filter((p) => p.results.some((r) => r.testId === String(t.id))).length,
  }));
  return { ok: true, people: list, tests: perTest, window: await repeatWindow(db) };
}

// Results as they arrive: {"<cn>|<testId>": {…, stages: {listening, reading, done}}}.
// The teacher's sheet follows a few seconds later, so whoever reads the sheet adds
// what is newer here.
const LIVE_KEEP_MS = 3 * 24 * 3600 * 1000;
const LIVE_FRESH_MS = 15 * 60 * 1000;
const liveTime = (e) => Math.max(0, ...Object.values((e && e.stages) || {}).map((t) => Date.parse(t) || 0));

async function withLiveResults(db, rows) {
  return withSiteMarks(db, await withLiveScores(db, rows));
}
async function withLiveScores(db, rows) {
  const live = Object.values((await db.get("LiveResults", "json")) || {}).filter((e) => Date.now() - liveTime(e) < LIVE_FRESH_MS);
  if (!live.length) return rows;
  const out = rows.slice();
  for (const e of live) {
    const i = out.findIndex((r) => String(r.CandidateNumber || "").trim() === e.CandidateNumber && String(r.TestID || "") === e.TestID);
    const scores = {};
    for (const f of ["Listening", "Reading"]) if (e[f] !== "-") scores[f] = e[f];
    if (i >= 0) out[i] = Object.assign({}, out[i], scores);
    else out.push({ CandidateNumber: e.CandidateNumber, Name: e.Name, Listening: e.Listening, Reading: e.Reading, TestID: e.TestID, Timestamp: e.Timestamp, Verified: e.Verified });
  }
  return out;
}

// Every result known, with what has just come in on top, and who is taking a test now.
// The page at /results shows these: all of them to the staff, their own to a candidate.
const TAKING_MS = 5 * 3600 * 1000;
async function resultEntries(db) {
  const titles = Object.fromEntries((await loadCatalog(db)).map((t) => [String(t.id), String(t.title || t.id)]));
  const live = (await db.get("LiveResults", "json")) || {}, out = {};
  const band = (v) => { const s = formatCommaScore(v); return /^\d/.test(s) ? s : "-"; };
  const raw = (v, b) => (b === "-" ? null : rawScore(v));
  const add = (cn, testId, r, stages) => {
    const e = { cn, testId, test: titles[testId] || testId || "Earlier test", name: String(r.Name || ""), at: Math.max(rowTime(r), liveTime({ stages })), attempt: String(r.AttemptID || ""), stages: stages || null };
    for (const f of SCORE_FIELDS) e[f.toLowerCase()] = band(r[f]);
    e.listeningRaw = raw(r.ListeningRaw, e.listening); e.readingRaw = raw(r.ReadingRaw, e.reading);
    if (e.overall === "-") e.overall = overallOf(e);
    e.state = stages && !stages.done && Date.now() - e.at < TAKING_MS ? "taking" : "in";
    out[cn + "|" + testId] = e;
  };
  for (const r of await allResultRows(db)) {
    const cn = String(r.CandidateNumber || "").trim(), testId = String(r.TestID || "").trim();
    const l = live[cn + "|" + testId], fresh = l && (l.AttemptID === String(r.AttemptID || "") || liveTime(l) >= rowTime(r));
    const row = Object.assign({}, r);
    if (fresh) for (const f of ["Listening", "Reading", "ListeningRaw", "ReadingRaw", "AttemptID"]) if (l[f] !== undefined && l[f] !== null && l[f] !== "-" && l[f] !== "") row[f] = l[f];
    if (cn) add(cn, testId, row, fresh ? l.stages : null);
  }
  const assigns = (await db.get("TestAssignments", "json")) || {};
  for (const p in assigns) for (const a of Array.isArray(assigns[p]) ? assigns[p] : []) {
    const k = a.cn + "|" + a.testId, at = Number(a.at) || 0;
    if (a.done || Date.now() - at > TAKING_MS || (out[k] && (out[k].state === "taking" || out[k].at > at))) continue;
    add(String(a.cn), String(a.testId), { At: new Date(at).toISOString() }, null);
    out[k].state = "taking"; out[k].stages = {};
  }
  return Object.values(out).sort((a, b) => b.at - a.at);
}

const forPage = (e) => { const o = Object.assign({}, e, { at: e.at ? new Date(e.at).toISOString() : "" }); delete o.attempt; return o; };

// Results with what is known about every question: right, wrong or empty, never the answers.
// The bands do not wait for it: without the marks the page simply shows no stats.
async function withMarks(env, entries) {
  const cns = [...new Set(entries.map((e) => e.cn))], by = {};
  if (cns.length && env.ACCOUNTS) {
    try { for (const m of await askAccounts(env, { op: "marks", cns })) (by[m.cn + "|" + m.test] = by[m.cn + "|" + m.test] || []).push(m); }
    catch (e) { console.error("No marks for the results", String(e)); }
  }
  return entries.map((e) => {
    const out = forPage(e);
    for (const m of ["listening", "reading"]) {
      const list = (by[e.cn + "|" + e.testId] || []).filter((x) => x.module === m), hit = list.find((x) => x.attempt === e.attempt) || list[list.length - 1];
      if (hit) (out.marks = out.marks || {})[m] = hit.marks;
    }
    return out;
  });
}

// Every test of one person, their earlier numbers too; somebody else on a shared phone keeps their own.
async function resultsOfPerson(db, dir, cn) {
  const me = dir[cn], name = (d) => String(d.name || "").trim().toLowerCase();
  return (await resultEntries(db)).filter((e) => e.cn === cn || (me && dir[e.cn] && me.phone && dir[e.cn].phone === me.phone && name(dir[e.cn]) === name(me)));
}

// Two ways in, both of them proof: the candidate number with the phone number it was
// registered with (what the bot asks for too), or the secret id of one finished test,
// which only the computer it was taken on knows and which opens that test alone.
async function handleResultView(env, body, ctx) {
  const db = env.MOCK_DB, b = body || {}, dir = await candidateDirectory(db);
  const attempt = String(b.attempt || "").trim();
  const nameOf = (e) => (dir[e.cn] && dir[e.cn].name) || e.name || "";
  if (attempt) {
    if (!/^[\w-]{16,64}$/.test(attempt)) return jsonResp({ ok: false, error: "NOT_FOUND" }, 404);
    const e = (await resultEntries(db)).find((x) => x.attempt === attempt);
    if (!e) return jsonResp({ ok: false, error: "NOT_FOUND" }, 404);
    await lookForMarks(env, ctx, [forPage(e)]);
    return jsonResp({ ok: true, name: nameOf(e), cn: e.cn, results: await withMarks(env, [e]) }, 200);
  }
  const cn = String(b.cn || "").trim(), phone = normPhone9(b.phone);
  if (!isCandidateNumber(cn) || !/^\d{9}$/.test(phone)) return jsonResp({ ok: false, error: "BAD_REQUEST" }, 400);
  const right = !!dir[cn] && dir[cn].phone === phone;
  if (await askRoster(env, { op: "gate", key: cn, miss: !right })) return jsonResp({ ok: false, error: "TOO_MANY" }, 429);
  if (!right) return jsonResp({ ok: false, error: "NO_MATCH" }, 404);
  const list = await resultsOfPerson(db, dir, cn);
  await lookForMarks(env, ctx, list.map(forPage));
  return jsonResp({ ok: true, name: dir[cn].name, cn, results: await withMarks(env, list.slice(0, 40)) }, 200);
}

function rawScore(v) {
  const n = Number(v);
  return v !== undefined && v !== null && v !== "" && Number.isInteger(n) && n >= 0 && n <= 40 ? n : null;
}

async function handleResultSubmit(env, body, ctx) {
  const db = env.MOCK_DB;
  const b = body && body.data && typeof body.data === "object" ? body.data : (body || {});
  const cn = String(b.CandidateNumber || b.candidateNumber || "").trim();
  if (!isCandidateNumber(cn)) {
    return jsonResp({ ok: false, error: "INVALID_CANDIDATE_NUMBER" }, 400);
  }
  const sheets = sheetsOf(b);
  const listening = sheets ? "-" : cleanBandScore(b.Listening);
  const reading = sheets ? "-" : cleanBandScore(b.Reading);
  if (listening === null || reading === null) {
    return jsonResp({ ok: false, error: "INVALID_BAND_SCORE" }, 400);
  }
  const testId = String(b.TestID || b.testId || "Unknown_Test").trim().slice(0, 80) || "Unknown_Test";
  let name = String(b.Name || "").trim().replace(/\s+/g, " ").slice(0, 120);

  // Verified = the candidate number was issued by this system (current test or
  // an earlier one). Unknown numbers are still stored, flagged for the teacher.
  let regs = (await db.get("Registrations", "json")) || [];
  if (!Array.isArray(regs)) regs = [];
  const reg = regs.find((r) => String(r.CandidateNumber || r.candidatenumber || "").trim() === cn);
  const ledger = (await db.get("CandidateLedger", "json")) || {};
  const known = reg || ledger[cn];
  if (!name && known) name = String((reg && (reg.Name || reg.name)) || (ledger[cn] && ledger[cn].n) || "");

  const record = {
    CandidateNumber: cn,
    Name: name,
    Listening: listening,
    Reading: reading,
    TestID: testId,
    Timestamp: String(b.Timestamp || new Date().toISOString()).slice(0, 40),
    Verified: known ? "Yes" : "No - candidate number not found",
  };
  // Platform attempts: which attempt, test content and renderer produced this row.
  // Retries of one attempt carry the same AttemptID and update the same row.
  const attemptId = String(b.AttemptID || "").trim();
  if (/^[\w-]{8,64}$/.test(attemptId)) {
    record.AttemptID = attemptId;
    record.ContentHash = String(b.ContentHash || "").replace(/[^\w: ]/g, "").slice(0, 80);
    record.RendererVersion = String(b.RendererVersion || "").replace(/[^\w.-]/g, "").slice(0, 20);
  }

  // Listening and Reading are sent as soon as each is submitted, the whole test at the
  // end. Parts may arrive in any order; a "-" never hides a score of the same attempt.
  const stage = b.Stage === "listening" || b.Stage === "reading" ? b.Stage : "done";
  const liveAll = (await db.get("LiveResults", "json")) || {};
  for (const k in liveAll) if (Date.now() - liveTime(liveAll[k]) > LIVE_KEEP_MS) delete liveAll[k];
  const liveKey = cn + "|" + testId;
  const before = record.AttemptID && liveAll[liveKey] && liveAll[liveKey].AttemptID === record.AttemptID ? liveAll[liveKey] : null;
  if (before) for (const f of ["Listening", "Reading"]) if (record[f] === "-") record[f] = before[f];
  // One candidate starting the same test over and over is trying answers out.
  const tries = !record.AttemptID || !liveAll[liveKey] ? 1 : (liveAll[liveKey].tries || 1) + (before ? 0 : 1);
  if (sheets && tries > 10) return jsonResp({ ok: false, error: "TOO_MANY" }, 429);
  const raw = { listening: before ? before.ListeningRaw : null, reading: before ? before.ReadingRaw : null }, marked = {};
  if (sheets) {
    for (const m of ["listening", "reading"]) {
      const f = m === "listening" ? "Listening" : "Reading";
      if (!sheets[m] || record[f] !== "-") continue; // what was handed in first counts
      const got = TEST_ID.test(testId) ? await markSheet(env, testId, m, sheets[m]) : null;
      if (!got) { console.error("No answer key, result not taken", testId, m); return jsonResp({ ok: false, error: "NO_KEY" }, 503); }
      record[f] = got.band; raw[m] = got.score; marked[m] = got.marks;
      if (got.other) record.Verified = "Check the marks - this test was changed after the candidate opened it";
    }
  } else {
    raw.listening = rawScore(b.ListeningRaw) ?? raw.listening; raw.reading = rawScore(b.ReadingRaw) ?? raw.reading;
    // A test of the platform is marked here. A score that comes ready-made is only what a page says.
    if (((await db.get("TestCatalog", "json")) || []).some((t) => t && t.id === testId)) record.Verified = "Check the marks - not marked by this site";
  }
  liveAll[liveKey] = {
    CandidateNumber: cn, Name: name, TestID: testId, AttemptID: record.AttemptID || "", Timestamp: record.Timestamp, Verified: record.Verified,
    Listening: record.Listening, Reading: record.Reading,
    ListeningRaw: raw.listening, ReadingRaw: raw.reading, tries,
    stages: Object.assign({}, before && before.stages, { [stage]: new Date().toISOString() }),
  };
  await db.put("LiveResults", JSON.stringify(liveAll));
  const finished = !!liveAll[liveKey].stages.done;

  // Which questions were right, for the candidate's own page. A score never waits for this.
  const marks = record.AttemptID ? cleanMarks(sheets ? marked : b.Marks) : null;
  if (marks && env.ACCOUNTS) {
    try { await askAccounts(env, { op: "mark", attempt: record.AttemptID, cn, test: testId, marks }); }
    catch (e) { console.error("Question marks not kept", String(e)); }
  }

  // The test handed out to this number stays theirs until the whole test is in.
  const assigns = (await db.get("TestAssignments", "json")) || {};
  let mark = null;
  for (const p in assigns) for (const a of Array.isArray(assigns[p]) ? assigns[p] : []) if (a.cn === cn && a.testId === testId) mark = a;
  if (mark && (finished ? !mark.done : !mark.live)) {
    if (finished) mark.done = true; else mark.live = true;
    await db.put("TestAssignments", JSON.stringify(assigns));
  }

  let resultsList = (await db.get("Results", "json")) || [];
  if (!Array.isArray(resultsList)) resultsList = [];
  const idx = resultsList.findIndex((r) =>
    String(r.CandidateNumber || "").trim() === cn && String(r.TestID || "") === testId);
  // Speaking came first: its mark waited for this test.
  const siteMarks = (await db.get("SiteMarks", "json")) || {}, early = siteMarks[cn + "|"];
  if (early) {
    if (!siteMarks[liveKey]) { siteMarks[liveKey] = early; record.Speaking = early.Speaking; }
    delete siteMarks[cn + "|"];
    await db.put("SiteMarks", JSON.stringify(siteMarks));
  }
  if (idx >= 0) resultsList[idx] = Object.assign({}, resultsList[idx], record);
  else resultsList.push(record);
  await db.put("Results", JSON.stringify(resultsList));
  const got = liveAll[liveKey];
  await recordHistory(db, [Object.assign({}, idx >= 0 ? resultsList[idx] : record, { At: new Date().toISOString(), ListeningRaw: got.ListeningRaw, ReadingRaw: got.ReadingRaw })]);

  // Update-or-insert one row in the Results sheet; Writing/Speaking/Overall that
  // teachers typed are never touched.
  const sync = gasCallWithRetry(env, {
    method: "UPSERT",
    sheet: "Results",
    body: { match: ["CandidateNumber", "TestID"], textColumns: RESULT_TEXT_COLUMNS, data: resultForSheet(record, reg ? reg.Phone || reg.phone : ledger[cn] && ledger[cn].p) },
  });
  // The page uploads the result document at the same moment; fetch our copy so
  // the bot can send it instantly.
  const warm = stage !== "done" ? null : (async () => {
    await new Promise((r) => setTimeout(r, env.__docDelay === undefined ? 8000 : env.__docDelay));
    await warmResultDoc(env, db, cn);
  })().catch((e) => console.error("result file not prepared", String(e)));
  if (ctx && typeof ctx.waitUntil === "function") { ctx.waitUntil(sync); if (warm) ctx.waitUntil(warm); }
  else await sync;

  return jsonResp({ ok: true, verified: !!known, updated: idx >= 0, stage }, 200);
}

// ----------------------------------------------------
// PENDING HOLDS
// A new or re-registered row is Confirmed=false until the candidate
// follows the Telegram bot link. Purge anything older than the hold window so
// the row (and its seat) never becomes a registration without the bot.
// ----------------------------------------------------
async function pendingHoldMinutes(db) {
  try {
    const settings = (await db.get("Settings", "json")) || {};
    const n = Number(settings.pending_hold_minutes);
    if (Number.isFinite(n) && n >= 5 && n <= 1440) return n;
  } catch (e) {}
  return PENDING_HOLD_MINUTES;
}

// Somebody repeated a confirmed registration on the website: until the bot confirms the
// new time, the confirmed one is kept beside it and comes back when nobody confirms.
const SEAT_FIELDS = ["Session", "SpeakingTime", "MainTime", "ExamType", "School", "Timestamp", "speakingtime", "maintime"];
function seatBefore(r) {
  const o = {};
  SEAT_FIELDS.forEach((k) => { if (r[k] !== undefined) o[k] = r[k]; });
  return o;
}
function seatBack(r) {
  SEAT_FIELDS.forEach((k) => { if (r.Before[k] !== undefined) r[k] = r.Before[k]; else delete r[k]; });
  r.Confirmed = true;
  delete r.Before;
  delete r.PendingSince;
}

async function purgeExpiredPending(db) {
  const rows = await db.get("Registrations", "json");
  if (!Array.isArray(rows) || rows.length === 0) return 0;
  const minutes = await pendingHoldMinutes(db);
  const cutoff = Date.now() - minutes * 60 * 1000;
  let dirty = false;
  const kept = rows.filter((r) => {
    if (r && r.Confirmed === true) return true;
    // Rows written before the hold stamp existed start their window now.
    if (r && !r.PendingSince) {
      r.PendingSince = new Date().toISOString();
      dirty = true;
      return true;
    }
    // A row without a readable timestamp is kept; it cannot be aged out safely.
    const ts = Date.parse((r && (r.PendingSince || "")) || "");
    if (!Number.isFinite(ts) || ts >= cutoff) return true;
    if (!r.Before) return false;
    seatBack(r);
    dirty = true;
    return true;
  });
  const removed = rows.length - kept.length;
  if (removed > 0 || dirty) {
    await db.put("Registrations", JSON.stringify(kept));
    if (removed > 0) console.log("Purged expired unconfirmed holds", { removed, minutes });
  }
  return removed;
}

// ----------------------------------------------------
// KV DATABASE HANDLER
// Serves Seats, Settings, and Registrations from edge
// ----------------------------------------------------
async function handleKV(request, env, subPath, qsParams, parsedBody, ctx) {
  const db = env.MOCK_DB;
  const token = env.BOT_TOKEN; // <-- Added this!
  if (!db) {
    return new Response(
      JSON.stringify({ error: "MOCK_DB KV namespace not bound" }),
      { status: 500 },
    );
  }

  const sheet = qsParams.sheet;
  const method = request.method;
  const payload = parsedBody && parsedBody.data ? parsedBody.data : parsedBody;

  const corsHeaders = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
  };

  const targetUrl = gasUrl(env);

  // Registrations reach Google Sheets through the KV mirror (see
  // withRegistrationMirror): every write to the Registrations key replaces the
  // sheet with the current rows. bgSync stays as a named no-op so the call
  // sites read clearly.
  function bgSync() {}

  // Awaited sync, used when the admin asks for confirmation (?confirm=1).
  async function runSyncConfirmed() {
    let rows = (await db.get("Registrations", "json")) || [];
    if (!Array.isArray(rows)) rows = [];
    return syncRegistrationsMirror(env, rows);
  }


  // ==========================================================
  // REGISTRATIONS — stored as a JSON Array in KV
  // ==========================================================
  if (sheet === "Registrations") {
    // Expired bot holds are not registrations; drop them before any read or write.
    await purgeExpiredPending(db);
    let rows = await db.get("Registrations", "json");
    if (!Array.isArray(rows)) rows = [];

    // Candidate numbers issued in earlier test cycles stay reserved, so a new
    // student never inherits someone else's number (and their results file).
    const usedNumbers = (await db.get("CandidateLedger", "json")) || {};
    const changed = backfillCandidateNumbers(rows, usedNumbers);
    if (changed) {
      await db.put("Registrations", JSON.stringify(rows));
      bgSync(); // Background sync to Google Sheets
    }

    // --- GET: return all registrations instantly ---
    if (method === "GET") {
      // If a search query is provided (e.g. ?Phone=...), filter
      if (subPath === "/search" || subPath.startsWith("/search")) {
        // A phone alone is no proof. Without the name on the row there is no
        // answer, and nobody gets the candidate number from here.
        const admin = isAdminRequest(request, env);
        const askedName = String(request.headers.get("x-candidate-name") || "").trim().toLowerCase();
        const askedCn = String(request.headers.get("x-candidate-number") || "").trim();
        const searchPhone = qsParams.Phone || qsParams.phone;
        const cleanSearchPhone = searchPhone ? String(searchPhone).replace(/\D/g, "").slice(-9) : null;
        const filtered = rows.map(correctRegistration).map(withoutLinkToken).filter((r) => {
          if (cleanSearchPhone) {
            const rPhone = String(r.Phone || r.phone || "").replace(/\D/g, "").slice(-9);
            if (rPhone !== cleanSearchPhone) return false;
          }
          if (!admin && cleanSearchPhone && askedCn && cnOf(r) === askedCn) return true; // the number stays right when staff correct the name
          if (!admin && (!askedName || String(r.Name || r.name || "").trim().toLowerCase() !== askedName)) return false;
          for (const key in qsParams) {
            if (key === "sheet" || key === "Phone" || key === "phone") continue;
            if (String(r[key]) !== String(qsParams[key])) return false;
          }
          return true;
        });
        if (!admin) filtered.forEach((r) => { delete r.CandidateNumber; delete r.candidatenumber; });
        return new Response(JSON.stringify(filtered), {
          status: 200,
          headers: corsHeaders,
        });
      }
      return new Response(JSON.stringify(rows.map(correctRegistration).map(withoutLinkToken)), {
        status: 200,
        headers: corsHeaders,
      });
    }

    // --- POST: add a new registration ---
    if (method === "POST" && payload) {
      if (!isAdminRequest(request, env) && registrationClosed(await readSettings(db))) {
        return jsonResp({ error: "REGISTRATION_CLOSED", message: "Registration for this test is closed." }, 403);
      }
      // A registration belongs to an account, and the only way to an account is Telegram.
      // Only the staff, signed in as admin, can hold a seat for somebody without one.
      let owner = 0;
      if (!isAdminRequest(request, env)) {
        let user = null;
        try { user = await sessionUser(request, env); }
        catch (e) { console.error("Sign-in not checked", String(e)); return jsonResp({ error: "SIGN_IN_DOWN", message: "The sign-in does not answer just now. Please try again in a minute." }, 503); }
        if (!user) return jsonResp({ error: "SIGN_IN", message: "Sign in with Telegram to register." }, 401);
        owner = user.id;
      }
      correctRegistration(payload);
      // A phone may hold several candidates (siblings, one shared handset).
      // The identity of a registration is phone + name: the SAME person
      // registering again — typically from a new device, where no local state
      // survives — updates their own row instead of being rejected, so their
      // session and speaking slot follow the latest registration.
      const phone = payload.Phone;
      const cleanPhone = phone ? String(phone).replace(/\D/g, "").slice(-9) : "";
      const cleanName = String(payload.Name || payload.name || "").trim().toLowerCase();
      let existingRow = null;
      const users = (await db.get("TelegramUsers", "json")) || {};
      if (cleanPhone && cleanName) {
        existingRow = rows.find((r) => {
          const rp = String(r.Phone || r.phone || "").replace(/\D/g, "").slice(-9);
          const rn = String(r.Name || r.name || "").trim().toLowerCase();
          return rp === cleanPhone && rn === cleanName;
        }) || null;
      }

      if (owner) {
        const mine = regsOfChat(rows, owner, await tgRecord(db, owner), users);
        if (existingRow && !mine.includes(existingRow) && regChats(users, existingRow).length)
          return jsonResp({ error: "TAKEN_BY_OTHER_CHAT", message: "This person is already registered from another Telegram account. Change the seat there, or ask the staff." }, 409);
        if (!existingRow && mine.length >= MAX_REGS_PER_CHAT)
          return jsonResp({ error: "TOO_MANY", message: "You have registered " + MAX_REGS_PER_CHAT + " people already. Please ask the staff to add more." }, 409);
      }

      // --- Authoritative scheduling validation (Main + Speaking) ---
      // For an update the candidate's own row is excluded from the seat count.
      const ownCn = existingRow ? String(existingRow.CandidateNumber || existingRow.candidatenumber || "").trim() : "";
      try {
        const roster = ownCn ? rows.filter((r) => String(r.CandidateNumber || r.candidatenumber || "").trim() !== ownCn) : rows;
        const conflict = await validateScheduling(db, roster, payload);
        if (conflict) {
          return new Response(JSON.stringify({ error: conflict }), {
            status: 409,
            headers: corsHeaders,
          });
        }
      } catch (vErr) {
        console.warn("Scheduling validation skipped (non-fatal):", vErr);
      }

      const updated = !!existingRow;
      const saved = await saveRegistration(db, rows, usedNumbers, payload, existingRow, owner);
      if (saved.lost) return jsonResp({ error: saved.lost }, 409);
      const candidateNumber = saved.cn;
      if (owner) {
        // Telegram vouches for this person already: the seat is theirs at once.
        if (!updated) await grantResults(db, owner, saved.cn);
        ctx.waitUntil(tellRegistered(env, owner, saved.row, updated).catch((e) => console.error("Registration not told", String(e))));
        return jsonResp({ created: updated ? 0 : 1, updated: updated ? 1 : 0, candidateNumber, linkToken: saved.row.LinkToken || "", confirmed: true, requiresTelegram: false }, updated ? 200 : 201);
      }

      // Chats already linked to this row, or proven to own this phone, can
      // confirm with one tap instead of opening the link.
      if (token) {
        try {
          const chats = Array.isArray(saved.row.TgChats) ? saved.row.TgChats.slice() : [];
          for (const c of tgChatsForPhone(users, cleanPhone).slice(0, 3)) {
            if (chats.indexOf(c) === -1 && (await tgRecord(db, c)).p === cleanPhone) chats.push(c);
          }
          const known = Array.isArray(saved.row.TgChats) && saved.row.TgChats.length > 0;
          for (const c of chats) await askToConfirmRow(token, c, saved.row, updated && known);
        } catch (e) { console.error("Confirmation request not sent", String(e)); }
      }

      return new Response(
        JSON.stringify({
          created: updated ? 0 : 1,
          updated: updated ? 1 : 0,
          candidateNumber: candidateNumber,
          linkToken: (existingRow ? existingRow.LinkToken : payload.LinkToken) || "",
          holdMinutes: await pendingHoldMinutes(db),
          confirmed: false,
          requiresTelegram: true,
        }),
        {
          status: updated ? 200 : 201,
          headers: corsHeaders,
        }
      );
    }

    // --- DELETE /Phone/{phone}: remove a registration ---
    // Either the admin hash, or proof the caller is the candidate: the exact
    // name or the candidate number on the row (a guessed phone number alone must
    // not cancel a seat). The number still works after staff corrected the name.
    if (method === "DELETE" && subPath.startsWith("/Phone/")) {
      const parts = subPath.split("/").filter(Boolean);
      if (parts.length === 2) {
        const phoneToDel = decodeURIComponent(parts[1]);
        const cleanPhoneToDel = phoneToDel.replace(/\D/g, "").slice(-9);

        const isAdmin = isAdminRequest(request, env);
        const claimedCn = String(request.headers.get("x-candidate-number") || "").trim();
        const byNumber = (r) => !!claimedCn && cnOf(r) === claimedCn &&
          String(r.Phone || r.phone || "").replace(/\D/g, "").slice(-9) === cleanPhoneToDel;
        const numbered = rows.some(byNumber);
        if (!isAdmin && !numbered) {
          const claimedName = String(request.headers.get("x-candidate-name") || "")
            .trim()
            .toLowerCase();
          if (!claimedName) {
            return new Response(
              JSON.stringify({ error: "Unauthorized: candidate name required" }),
              { status: 403, headers: corsHeaders },
            );
          }
          let rows0 = await db.get("Registrations", "json");
          if (!Array.isArray(rows0)) rows0 = [];
          const owns = rows0.some((r) => {
            const rp = String(r.Phone || r.phone || "").replace(/\D/g, "").slice(-9);
            const nm = String(r.Name || r.name || "").trim().toLowerCase();
            return rp === cleanPhoneToDel && nm === claimedName;
          });
          if (!owns) {
            return new Response(
              JSON.stringify({ error: "Unauthorized: name does not match this registration" }),
              { status: 403, headers: corsHeaders },
            );
          }
        }

        const claimedNameForDel = String(request.headers.get("x-candidate-name") || "").trim().toLowerCase();
        const before = rows;
        rows = rows.map(correctRegistration).filter((r) => {
          const rp = String(r.Phone || r.phone || "").replace(/\D/g, "").slice(-9);
          if (rp !== cleanPhoneToDel) return true;
          if (numbered) return !byNumber(r);
          // Shared phone: remove only the named candidate; admin without a name
          // clears every registration on that phone.
          if (isAdmin && !claimedNameForDel) return false;
          const nm = String(r.Name || r.name || "").trim().toLowerCase();
          return claimedNameForDel ? nm !== claimedNameForDel : false;
        });
        const removed = before.filter((r) => rows.indexOf(r) === -1);
        await db.put("Registrations", JSON.stringify(rows));
        if (token) {
          try {
            const users = (await db.get("TelegramUsers", "json")) || {};
            const cancelTexts = await loadBotTexts(db);
            const told = [], copies = sentCopies(db, token);
            for (const r of removed) for (const c of regChats(users, r)) {
              if (told.indexOf(c) !== -1) continue;
              told.push(c);
              const res = await sendTelegram(token, "sendMessage", { chat_id: c, text: cancelTexts.bot_text_cancellation, parse_mode: "HTML" });
              if (res && res.ok) copies.add("Registration cancelled", cancelTexts.bot_text_cancellation, r);
            }
            await copies.send();
          } catch (e) { console.error("Cancellation message not sent", String(e)); }
        }
        // When the client requests confirmation (admin cancellation), AWAIT
        // the GAS sync and return its status. Otherwise keep fire-and-forget.
        if (qsParams.confirm === "1") {
          const sync = await runSyncConfirmed();
          return new Response(
            JSON.stringify({
              deleted: 1,
              sheetsSync: sync.ok ? "ok" : "failed",
              sheetsError: sync.ok ? undefined : sync.error,
            }),
            { status: 200, headers: corsHeaders }
          );
        }
        bgSync();
      }
      return new Response(JSON.stringify({ deleted: 1 }), {
        status: 200,
        headers: corsHeaders,
      });
    }

    // --- PATCH /Phone/{phone}: update a registration ---
    if (method === "PATCH" && subPath.startsWith("/Phone/")) {
      const parts = subPath.split("/").filter(Boolean);
      if (parts.length === 2 && payload) {
        correctRegistration(payload);
        const phoneToUpdate = decodeURIComponent(parts[1]);
        const cleanPhoneToUpdate = phoneToUpdate.replace(/\D/g, "").slice(-9);
        // Two candidates can share a phone: only touch the row the caller names.
        const reqName = String(request.headers.get("X-Candidate-Name") || "").trim().toLowerCase();
        // An admin may edit any row; a candidate must prove the row is theirs
        // with the name on it (a guessed phone number alone is not enough).
        const isAdmin = isAdminRequest(request, env);
        const reqNumber = String(request.headers.get("X-Candidate-Number") || "").trim();
        let ownCn = "", guard = null;
        if (!isAdmin) {
          if (!reqName) {
            return new Response(
              JSON.stringify({ error: "Unauthorized: candidate name required" }),
              { status: 403, headers: corsHeaders },
            );
          }
          const mine = rows.find((r) => normPhone9(r.Phone || r.phone) === cleanPhoneToUpdate && !!reqNumber && cnOf(r) === reqNumber) ||
            rows.find((r) => normPhone9(r.Phone || r.phone) === cleanPhoneToUpdate && String(r.Name || r.name || "").trim().toLowerCase() === reqName);
          if (!mine) {
            return new Response(
              JSON.stringify({ error: "Unauthorized: name does not match this registration" }),
              { status: 403, headers: corsHeaders },
            );
          }
          // A candidate changes the time (and the school), nothing else: no renaming,
          // no other phone or number, no confirming themselves.
          for (const k of Object.keys(payload)) if (!["Session", "SpeakingTime", "MainTime", "ExamType", "School"].includes(k)) delete payload[k];
          ownCn = cnOf(mine);
          const next = Object.assign({}, mine, payload);
          if (plainLabel(next.Session) !== plainLabel(mine.Session) || normalizeTimeLabel(next.SpeakingTime) !== normalizeTimeLabel(mine.SpeakingTime)) {
            const settings = await readSettings(db);
            if (registrationClosed(settings)) return jsonResp({ error: "REGISTRATION_CLOSED", message: "Registration for this test is closed." }, 403);
            const conflict = await validateScheduling(db, rows.filter((r) => r !== mine), next);
            if (conflict) return jsonResp({ error: conflict }, 409);
            guard = seatGuard(settings, next);
          }
        }
        const reqCn = isAdmin
          ? String(payload.CandidateNumber || payload.candidatenumber || "").trim()
          : "";
        let updated = 0;
        const changedRows = [];
        rows = rows.map((r) => {
          const rp = String(r.Phone || r.phone || "").replace(/\D/g, "").slice(-9);
          if (rp === cleanPhoneToUpdate) {
            const rowCn = String(r.CandidateNumber || r.candidatenumber || "").trim();
            const rowName = String(r.Name || r.name || "").trim().toLowerCase();
            const targeted = ownCn ? rowCn === ownCn : reqName ? rowName === reqName : reqCn ? rowCn === reqCn : isAdmin;
            if (!targeted) return correctRegistration(r);
            updated++;
            var correctedRow = correctRegistration(r);
            var merged = Object.assign({}, correctedRow, payload);
            var oldCN = correctedRow.CandidateNumber || correctedRow.candidatenumber;
            if (oldCN && !merged.CandidateNumber && !merged.candidatenumber) {
              merged.CandidateNumber = oldCN;
            }
            // The sheet sync and the bot notification read the lowercase mirrors;
            // keep them in step with the PascalCase fields, as POST does.
            if (merged.SpeakingTime !== undefined) merged.speakingtime = merged.SpeakingTime;
            if (merged.MainTime !== undefined) merged.maintime = merged.MainTime;
            if (merged.Confirmed === true) delete merged.Before;
            changedRows.push(merged);
            return merged;
          }
          return correctRegistration(r);
        });
        if (updated > 0) {
          const full = await db.put("Registrations", JSON.stringify(rows), guard ? { guard } : undefined);
          if (full) return jsonResp({ error: full }, 409);

          if (token) {
            try {
              const users = (await db.get("TelegramUsers", "json")) || {};
              const settings = await readSettings(db);
              const texts = await loadBotTexts(db);
              const copies = sentCopies(db, token);
              for (const r of changedRows) {
                const text = registrationText(r, settings, texts, texts.bot_text_registration_updated_prefix);
                let ok = false;
                for (const c of regChats(users, r)) {
                  const res = await sendTelegram(token, "sendMessage", { chat_id: c, text, parse_mode: "HTML", disable_web_page_preview: true });
                  if (res && res.ok) ok = true;
                }
                if (ok) copies.add("Registration changed", text, r);
              }
              await copies.send();
            } catch (e) { console.error("Update message not sent", String(e)); }
          }
        }
        return new Response(JSON.stringify({ updated: updated }), {
          status: 200,
          headers: corsHeaders,
        });
      }
    }

    // Fallback
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: corsHeaders,
    });
  }

  // ==========================================================
  // RESULTS — stored as a JSON Array in KV & Google Sheets
  // ==========================================================
  if (sheet === "Results") {
    let resultsList = await db.get("Results", "json");
    if (!Array.isArray(resultsList)) resultsList = [];

    if (method === "GET") {
      // Pull latest teacher edits directly from Google Sheets "Results" tab if configured
      if (targetUrl && !targetUrl.includes("PASTE_YOUR_WEB")) {
        try {
          resultsList = (await pullSheet(env, db, ctx, subPath)) || resultsList;
        } catch (gasErr) {
          console.warn("GAS fetch for Results sheet fallback:", gasErr);
        }
      }

      if (subPath === "/search" || subPath.startsWith("/search")) {
        const filtered = resultsList.filter((r) => {
          for (const key in qsParams) {
            if (key === "sheet") continue;
            if (String(r[key] || "").toLowerCase() !== String(qsParams[key] || "").toLowerCase()) return false;
          }
          return true;
        });
        return new Response(JSON.stringify(filtered), {
          status: 200,
          headers: corsHeaders,
        });
      }
      return new Response(JSON.stringify(resultsList), {
        status: 200,
        headers: corsHeaders,
      });
    }

    if (method === "POST" && payload) {
      const cn = String(payload.CandidateNumber || "").trim();
      const existingIdx = cn ? resultsList.findIndex(r => String(r.CandidateNumber || "").trim() === cn) : -1;

      // Check if candidate belongs to an L+R Only session
      let regs = (await db.get("Registrations", "json")) || [];
      let candReg = regs.find(r => String(r.CandidateNumber || r.candidatenumber || "").trim() === cn);
      let isLROnly = false;
      if (candReg) {
        let settings = (await db.get("Settings", "json")) || {};
        let cfgRaw = settings.session_config;
        if (cfgRaw) {
          try {
            let sessions = typeof cfgRaw === "string" ? JSON.parse(cfgRaw) : cfgRaw;
            let sessObj = sessions.find(s => String(s.label).trim() === String(candReg.Session || candReg.session || "").replace(/ \(est\.\)$/, "").trim());
            if (sessObj && (sessObj.speakingEnabled === false || Number(sessObj.teachers) <= 0)) {
              isLROnly = true;
            }
          } catch (e) {}
        }
      }

      const rawListening = payload.Listening || payload.ListeningBandScore;
      const rawReading = payload.Reading || payload.ReadingBandScore;
      const rawWriting = isLROnly ? "-" : (payload.Writing || payload.WritingBandScore);
      const rawSpeaking = isLROnly ? "-" : (payload.Speaking || payload.SpeakingBandScore);
      const rawOverall = isLROnly ? "-" : (payload.Overall || payload.OverallBandScore);

      const record = {
        CandidateNumber: cn || "000000",
        Name: payload.Name || (candReg ? (candReg.Name || candReg.name) : "Candidate"),
        Listening: formatCommaScore(rawListening),
        Reading: formatCommaScore(rawReading),
        Writing: formatCommaScore(rawWriting),
        Speaking: formatCommaScore(rawSpeaking),
        Overall: formatCommaScore(rawOverall),
        TestID: payload.TestID || "Mock_Exam",
        Timestamp: payload.Timestamp || new Date().toISOString()
      };

      if (existingIdx >= 0) {
        resultsList[existingIdx] = Object.assign({}, resultsList[existingIdx], record);
      } else {
        resultsList.push(record);
      }

      await db.put("Results", JSON.stringify(resultsList));

      // Direct header-aware sync to Google Sheets "Results" tab
      if (targetUrl && !targetUrl.includes("PASTE_YOUR_WEB")) {
        ctx.waitUntil(
          (async () => {
            try {
              // Update the candidate's row for this test instead of appending a
              // duplicate every time the admin saves.
              await gasCallWithRetry(env, {
                method: "UPSERT",
                sheet: "Results",
                body: { match: ["CandidateNumber", "TestID"], textColumns: RESULT_TEXT_COLUMNS, data: resultForSheet(record, candReg && (candReg.Phone || candReg.phone)) },
              });
            } catch (e) {
              console.error("Results sheet GAS sync error:", e);
            }
          })()
        );
      }

      return new Response(JSON.stringify({ ok: true, record }), {
        status: 200,
        headers: corsHeaders,
      });
    }

    if (method === "DELETE") {
      await db.put("Results", JSON.stringify([]));
      return new Response(JSON.stringify({ ok: true, cleared: true }), {
        status: 200,
        headers: corsHeaders,
      });
    }
  }

  // ==========================================================
  // SEATS & SETTINGS — stored as a JSON Object in KV
  // ==========================================================
  let dataObj = await db.get(sheet, "json");
  if (!dataObj) dataObj = {};

  // READ OPERATIONS (GET)
  if (method === "GET") {
    if (sheet === "Seats") {
      let authSeats = await computeAuthoritativeSeats(db);
      if (subPath.startsWith("/search")) {
        let sid = qsParams.Slot;
        let val = authSeats[sid] !== undefined ? authSeats[sid] : (sid && sid.startsWith("speak_") ? 1 : 0);
        return new Response(
          JSON.stringify([{ Slot: sid, Remaining: val }]),
          { status: 200, headers: corsHeaders },
        );
      } else {
        let arr = Object.keys(authSeats).map((k) => ({
          Slot: k,
          Remaining: authSeats[k],
        }));
        return new Response(JSON.stringify(arr), {
          status: 200,
          headers: corsHeaders,
        });
      }
    } else if (sheet === "Settings") {
      if (!isAdminRequest(request, env)) {
        for (const k of Object.keys(dataObj)) if (PRIVATE_SETTINGS_RE.test(k)) delete dataObj[k];
      }
      if (subPath.startsWith("/search")) {
        let k = qsParams.Key;
        if (k && dataObj[k] !== undefined) {
          return new Response(JSON.stringify([{ Value: dataObj[k] }]), {
            status: 200,
            headers: corsHeaders,
          });
        }
      } else {
        let arr = Object.keys(dataObj).map((k) => ({
          Key: k,
          Value: dataObj[k],
        }));
        return new Response(JSON.stringify(arr), {
          status: 200,
          headers: corsHeaders,
        });
      }
    }
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: corsHeaders,
    });
  }

  // Test date before this write, to spot "new date set after the old test".
  const prevAnchor = sheet === "Settings" ? testAnchor(dataObj) : "", was = sheet === "Settings" ? Object.assign({}, dataObj) : null;

  // WRITE OPERATIONS (POST, PATCH, DELETE)
  if (sheet === "Seats") {
    if (method === "POST") {
      if (payload && typeof payload.Seats === "object") {
        dataObj = payload.Seats;
      } else if (Array.isArray(payload)) {
        dataObj = {};
        payload.forEach(function (item) {
          let k = item.Slot || item.id;
          if (k) dataObj[k] = Number(item.Remaining !== undefined ? item.Remaining : item.remaining || 0);
        });
      } else if (payload) {
        let k = payload.Slot || payload.slot;
        if (k) dataObj[k] = Number(payload.Remaining !== undefined ? payload.Remaining : payload.remaining || 0);
      }
    } else if (method === "PATCH" || method === "DELETE") {
      let parts = subPath.split("/").filter(Boolean);
      if (parts.length === 2 && parts[0] === "Slot") {
        let k = decodeURIComponent(parts[1]);
        if (method === "DELETE") {
          delete dataObj[k];
        } else if (payload && payload.Remaining !== undefined) {
          dataObj[k] = Number(payload.Remaining);
        }
      }
    }
  } else if (sheet === "Settings") {
    if (method === "POST" || method === "PATCH") {
      if (payload && typeof payload.Settings === "object") {
        Object.assign(dataObj, payload.Settings);
      } else if (payload && payload.Key && payload.Value !== undefined) {
        dataObj[payload.Key] = payload.Value;
      } else {
        let parts = subPath.split("/").filter(Boolean);
        if (parts.length === 2 && parts[0] === "Key") {
          let k = decodeURIComponent(parts[1]);
          if (payload && payload.Value !== undefined) {
            dataObj[k] = payload.Value;
          }
        }
      }
    }
  }

  // New test date while the previous test is over but its data is still
  // there (the automatic cleanup runs N days later): clear the old test's
  // registrations now, so the new test starts with an empty list and sheet.
  let clearedOldTest = 0;
  if (sheet === "Settings") {
    const newAnchor = testAnchor(dataObj);
    if (
      prevAnchor &&
      newAnchor !== prevAnchor &&
      dataObj.cleaned_up !== prevAnchor &&
      testDayIsOver(prevAnchor)
    ) {
      clearedOldTest = await cleanupTestCycle(env, prevAnchor);
      dataObj.cleaned_up = prevAnchor;
      dataObj.bot_schedule_fired = "{}";
      if (token) {
        try {
          await sendTelegram(token, "sendMessage", {
            chat_id: ADMIN_TELEGRAM_ID,
            text: "🧹 <b>Old test cleared</b>\n\nA new test date was set, so the " + clearedOldTest +
              " registration(s) from the previous test and the Registrations sheet were cleared. Results are kept.",
            parse_mode: "HTML",
          });
        } catch (e) {}
      }
    }
  }

  const timetable = was && TIMETABLE_KEYS.some((k) => String(was[k] || "") !== String(dataObj[k] || ""));
  if (timetable || (was && testAnchor(dataObj) !== prevAnchor)) holdDay(was, dataObj, await readRegistrations(db));
  const fewer = !!timetable && poolSize(dataObj) < poolSize(was);
  // The hourly check leaves a timetable alone that is a minute old, and finishes this one if we are cut short.
  if (timetable) await db.put("TimetableMark", JSON.stringify({ at: Date.now(), fewer }));

  // WRITE STATE BACK TO EDGE
  await db.put(sheet, JSON.stringify(dataObj));
  // Other times: whoever holds one that is gone now gets the nearest free one and is told.
  let seats = null;
  if (timetable) {
    try {
      seats = await applySeatMoves(env, was, dataObj, fewer);
      if (fewer) await db.put("TimetableMark", JSON.stringify({ at: Date.now(), fewer: false }));
    } catch (e) { console.error("Seats not moved", String(e)); seats = { failed: true }; }
    try { seats.keep = JSON.parse(dataObj.session_day_config || "{}").keep || ""; } catch (e) {}
  }
  return new Response(JSON.stringify(Object.assign({ updated: 1, deleted: 1, clearedOldTest }, seats ? { seats } : {})), {
    status: 200,
    headers: corsHeaders,
  });
}

// ============================================================
// TELEGRAM BOT
// ============================================================

const ADMIN_TELEGRAM_ID = 85075658; // always an admin; more in Settings.admin_chat_ids
// Settings the public site does not need and must not see.
const PRIVATE_SETTINGS_RE = /^(admin_|notify_|broadcast_|bot_|payment_|cron_|reminder_sent|cleaned_up|test_repeat_window)/;
const UZT_OFFSET_MS = 5 * 60 * 60 * 1000; // UTC+5

async function sendTelegram(token, method, body, retries = 3) {
  var url = "https://api.telegram.org/bot" + token + "/" + method;
  for (var attempt = 0; attempt <= retries; attempt++) {
    try {
      var resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      var data = await resp.json();
      
      if (data && data.ok) {
        return data;
      }
      
      // If it's a rate limit error (429) and we have retries left
      if (data && data.error_code === 429 && attempt < retries) {
        var retryAfter = 1;
        if (data.parameters && typeof data.parameters.retry_after === "number") {
          retryAfter = data.parameters.retry_after;
        }
        // Sleep for (retryAfter * 1000) + 500ms buffer
        await new Promise(function(resolve) {
          setTimeout(resolve, retryAfter * 1000 + 500);
        });
        continue; // Retry the loop
      }
      
      return data; // Return other errors or when retries are exhausted
    } catch (e) {
      if (attempt === retries) throw e;
      // Network failure: sleep 1 second and retry
      await new Promise(function(resolve) {
        setTimeout(resolve, 1000);
      });
    }
  }
}

async function handleBotAsync(update, env) {
  var token = env.BOT_TOKEN;
  var db = env.MOCK_DB;
  if (!token || !db || !update) return;
  var chatId = 0;
  try {
    if (update.callback_query) {
      chatId = update.callback_query.from && update.callback_query.from.id;
      return await handleCallback(db, token, env, update.callback_query);
    }
    var message = update.message;
    if (!message || !message.chat || !message.from) return;
    // Personal data never goes into a group chat.
    if (message.chat.type && message.chat.type !== "private") return;
    chatId = message.chat.id;
    await handleBotMessage(db, token, env, message, chatId);
  } catch (err) {
    var detail = String((err && err.message) || err).slice(0, 300);
    console.error("Bot update failed", detail);
    try { await db.put("bot_last_error", JSON.stringify({ at: new Date().toISOString(), error: detail })); } catch (e) {}
    if (chatId) {
      try {
        await sendTelegram(token, "sendMessage", { chat_id: chatId, text: "Something went wrong on our side. Please try again in a minute.", reply_markup: getReplyKeyboard() }, 0);
      } catch (e) {}
    }
  }
}

async function handleBotMessage(db, token, env, message, chatId) {
  if (message.contact) return botContact(db, token, chatId, env, message);

  var text = String(message.text || "").trim();
  var low = text.toLowerCase();
  var isAdmin = adminIdsOf(await readSettings(db)).indexOf(message.from.id) !== -1;
  if (isAdmin && message.reply_to_message && (await relayAdminReply(db, token, message))) return;

  if (low === "/start" || low.startsWith("/start ")) {
    var payload = text.slice(7).trim();
    if (LINK_TOKEN_RE.test(payload)) return botDeepLinkToken(db, token, chatId, env, payload, message.from);
    if (SIGNIN_RE.test(payload)) return botSignin(db, token, chatId, env, message.from, payload);
    if (RESULT_LINK_RE.test(payload)) return botResultLink(db, token, chatId, env, payload);
    if (payload === "register") return botRegister(db, token, chatId, env);
    if (payload === "results") return botResults(db, token, chatId, env);
    if (payload === "status") return botStatus(db, token, chatId, env);
    if (payload) {
      // Links with a phone or candidate number in them can be guessed.
      await sendTelegram(token, "sendMessage", {
        chat_id: chatId, reply_markup: getReplyKeyboard(),
        text: "❌ This link does not work any more. Press Register below, or use the Telegram button on your registration page.",
      });
      return;
    }
    return botWelcome(db, token, chatId, env);
  }

  if (low === "/login") return botSignin(db, token, chatId, env, message.from, "");

  // Buttons are matched by their words, so keyboards sent earlier keep working.
  if (low === "/register" || /\bregister\b/.test(low) && text.length < 30) return botRegister(db, token, chatId, env);
  if (low === "/status" || low === "/candidate" || low.includes("my status") || low.includes("my registration") || low.includes("candidate number")) {
    return botStatus(db, token, chatId, env);
  }
  var cnTyped = text.match(/^(?:\/results\s+)?#?\s*(\d+)$/i);
  if (cnTyped && isCandidateNumber(cnTyped[1])) return botRequestResultByCandidate(db, token, chatId, env, cnTyped[1]);
  if (low === "/results" || low.includes("my results") || low.includes("get results")) return botResults(db, token, chatId, env);
  if (low === "/location" || text === "📍 Location") return botText(db, token, chatId, "bot_text_location");
  if (low === "/rules" || low.includes("test rules")) return botText(db, token, chatId, "bot_text_rules");
  if (low === "/help" || text === "❓ Help") return botText(db, token, chatId, "bot_text_help");
  if (low === "/cancel" || low === "cancel" || low.includes("back to menu")) {
    await sendTelegram(token, "sendMessage", { chat_id: chatId, text: "Main menu", reply_markup: getReplyKeyboard() });
    return;
  }

  if (/^\/(admin|stats|send_now|find)\b/.test(low)) {
    if (!isAdmin) {
      await sendTelegram(token, "sendMessage", { chat_id: chatId, text: "⛔ This command is for admins only.\n\nTo become one, give this Telegram ID to the test centre: " + message.from.id });
      return;
    }
    if (low === "/stats") return botStats(db, token, chatId);
    if (low === "/send_now") return adminBotAction(db, token, env, chatId, "remind");
    if (low.startsWith("/find")) return adminFind(token, env, chatId, text.slice(5));
    await sendTelegram(token, "sendMessage", {
      chat_id: chatId, parse_mode: "HTML", reply_markup: adminMenu(),
      text: "🛠 <b>Admin</b>\n\nFind a candidate: <code>/find name, phone or number</code>\nTo answer a candidate's question, reply to the message the bot forwarded.",
    });
    return;
  }

  // A typed phone number proves nothing; the button does.
  if (/^\+?[\d\s()-]{9,18}$/.test(text)) {
    return askForPhone(token, chatId, "Typing a phone number is not enough, because anyone could type yours.");
  }

  if (isAdmin) {
    await sendTelegram(token, "sendMessage", { chat_id: chatId, text: "Send /admin for the admin menu." });
    return;
  }
  await sendTelegram(token, "sendMessage", {
    chat_id: chatId,
    text: "Shall I pass this message to the test centre?",
    reply_to_message_id: message.message_id,
    allow_sending_without_reply: true,
    reply_markup: { inline_keyboard: [[{ text: "✉️ Yes, send it", callback_data: "fw:" + message.message_id }]] },
  });
}

function getReplyKeyboard() {
  return {
    keyboard: [
      [{ text: "📝 Register" }],
      [{ text: "📋 My registration" }, { text: "📊 My results" }],
      [{ text: "📍 Location" }, { text: "⚠️ Test rules" }, { text: "❓ Help" }],
    ],
    resize_keyboard: true,
    is_persistent: true,
  };
}

async function botWelcome(db, token, chatId, env) {
  var texts = await loadBotTexts(db);
  await sendTelegram(token, "sendMessage", { chat_id: chatId, text: texts.bot_text_welcome, parse_mode: "HTML", reply_markup: getReplyKeyboard() });
  var settings = await readSettings(db);
  // Somebody with a seat sees it, not an offer to book one.
  if ((await seatsOfChat(db, chatId)).length) return botStatus(db, token, chatId, env);
  if (!registrationClosed(settings)) await botRegister(db, token, chatId, env);
}

async function botText(db, token, chatId, key) {
  var texts = await loadBotTexts(db);
  await sendTelegram(token, "sendMessage", { chat_id: chatId, text: texts[key], parse_mode: "HTML", reply_markup: getReplyKeyboard() });
}

// --- Telegram user map: one phone may have several candidates and therefore
// several chats (two siblings can share a handset). Values are string[] with
// legacy single-string entries still accepted.
function normPhone9(v) {
  return String(v == null ? "" : v).replace(/\D/g, "").slice(-9);
}

function tgChatsForPhone(users, phone) {
  var key = normPhone9(phone);
  if (!key) return [];
  var v = users && users[key];
  if (!v) return [];
  var arr = Array.isArray(v) ? v : [v];
  var out = [];
  for (var i = 0; i < arr.length; i++) {
    var c = arr[i];
    if (c === undefined || c === null || c === "") continue;
    if (out.indexOf(c) === -1) out.push(c);
  }
  return out;
}

function tgAllChats(users) {
  var out = [];
  if (!users || typeof users !== "object") return out;
  Object.keys(users).forEach(function (k) {
    tgChatsForPhone(users, k).forEach(function (c) {
      if (out.indexOf(c) === -1) out.push(c);
    });
  });
  return out;
}

// Union of two phone -> chats maps (current TelegramUsers + the directory of
// links kept from earlier test cycles).
function mergeTgMaps(a, b) {
  var out = {};
  [a, b].forEach(function (m) {
    if (!m || typeof m !== "object") return;
    Object.keys(m).forEach(function (k) {
      tgChatsForPhone(m, k).forEach(function (c) { tgLinkPhone(out, k, c); });
    });
  });
  return out;
}

function tgLinkPhone(users, phone, chatId) {
  var key = normPhone9(phone);
  if (!key) return users;
  var chats = tgChatsForPhone(users, key);
  if (chats.indexOf(chatId) === -1) chats.push(chatId);
  users[key] = chats;
  return users;
}

// ============================================================
// WHO MAY SEE WHICH RESULTS
// A typed phone or candidate number proves nothing: both are easy to know. A
// chat reaches a candidate's results only through one of these:
//   1. its own Telegram number, shared with Telegram's contact button and equal
//      to the phone the candidate registered with (record.p);
//   2. a grant for that one candidate number (record.g): the chat that completed
//      the brand-new registration, a one-time link made by an admin, or an admin
//      pressing Allow on an access request.
// One KV key per chat ("tg:<chatId>") so two people never overwrite each other;
// the same facts sit in the key's metadata, so one list call indexes them all.
// ============================================================
const MAX_GRANTS = 40;
const RESULT_LINK_RE = /^r[A-Za-z0-9]{20}$/;
const RESULT_LINK_TTL_S = 7 * 24 * 3600;

async function tgRecord(db, chatId) {
  const r = (await db.get("tg:" + chatId, "json")) || {};
  return { p: normPhone9(r.p), g: Array.isArray(r.g) ? r.g.map(String) : [], at: r.at || "", n: String(r.n || "") };
}

async function saveTgRecord(db, chatId, rec) {
  rec.g = rec.g.filter((v, i, a) => isCandidateNumber(v) && a.indexOf(v) === i).slice(-MAX_GRANTS);
  await db.put("tg:" + chatId, JSON.stringify(rec), { metadata: { p: rec.p, g: rec.g } });
  return rec;
}

async function grantResults(db, chatId, cn) {
  const rec = await tgRecord(db, chatId);
  if (rec.g.indexOf(String(cn)) !== -1) return rec;
  rec.g.push(String(cn));
  return saveTgRecord(db, chatId, rec);
}

// Everything known about proven chats: phone -> chats and candidate number -> chats.
async function tgAccessIndex(db) {
  const idx = { byPhone: {}, byCn: {} };
  let cursor;
  do {
    const page = await db.list({ prefix: "tg:", cursor });
    for (const k of page.keys) {
      const chat = Number(k.name.slice(3));
      const m = k.metadata || (await db.get(k.name, "json")) || {};
      const p = normPhone9(m.p);
      if (p) (idx.byPhone[p] = idx.byPhone[p] || []).push(chat);
      for (const cn of m.g || []) (idx.byCn[cn] = idx.byCn[cn] || []).push(chat);
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return idx;
}

function chatsAllowedFor(idx, cn, phone) {
  const out = (idx.byCn[cn] || []).slice();
  for (const c of idx.byPhone[normPhone9(phone)] || []) if (out.indexOf(c) === -1) out.push(c);
  return out;
}

// The candidate numbers this chat may open, newest first.
async function chatAccess(db, chatId, known) {
  const rec = known || (await tgRecord(db, chatId));
  const dir = await candidateDirectory(db);
  const cns = rec.g.slice();
  if (rec.p) {
    for (const cn in dir) if (dir[cn].phone === rec.p && cns.indexOf(cn) === -1) cns.push(cn);
  }
  const rows = cns.length ? await allResultRows(db) : [];
  const last = {};
  for (const r of rows) {
    const cn = String(r.CandidateNumber || "").trim();
    if (cns.indexOf(cn) !== -1) last[cn] = Math.max(last[cn] || 0, rowTime(r) || 1);
  }
  cns.sort((a, b) => (last[b] || 0) - (last[a] || 0));
  return { rec, dir, cns, withResults: cns.filter((cn) => last[cn]) };
}

// Chats that get the messages about one registration (reminders, changes). Rows
// linked before chats were stored per row fall back to the phone map.
function regChats(users, reg) {
  const own = Array.isArray(reg && reg.TgChats) ? reg.TgChats.filter(Boolean) : [];
  if (own.length) return own;
  return tgChatsForPhone(users, reg && (reg.Phone || reg.phone)).slice(0, 1);
}

function cnOf(reg) {
  return String((reg && (reg.CandidateNumber || reg.candidatenumber)) || "").trim();
}

async function readRegistrations(db) {
  const rows = await db.get("Registrations", "json");
  return Array.isArray(rows) ? rows : [];
}

// Registrations a chat may see and change: linked to it, or on its proven phone.
function regsOfChat(regs, chatId, rec, users) {
  return regs.filter((r) =>
    regChats(users, r).indexOf(chatId) !== -1 ||
    (rec && rec.p && normPhone9(r.Phone || r.phone) === rec.p));
}

// Attach a chat to one registration and confirm it. Results access comes with it
// only for the first chat on a brand-new registration: repeating somebody's name
// and phone on the website also yields their link, and must not open their results.
async function linkRowToChat(db, cn, chatId) {
  const regs = await readRegistrations(db);
  const row = regs.find((r) => cnOf(r) === cn);
  if (!row) return null;
  const before = Array.isArray(row.TgChats) ? row.TgChats.filter(Boolean) : [];
  const grant = before.length === 0 && row.Fresh === true;
  const others = before.filter((c) => c !== chatId);
  const isNew = before.indexOf(chatId) === -1;
  row.TgChats = [chatId].concat(others).slice(0, 3);
  row.Confirmed = true;
  delete row.Fresh;
  delete row.Before;
  await db.put("Registrations", JSON.stringify(regs));
  const users = (await db.get("TelegramUsers", "json")) || {};
  await db.put("TelegramUsers", JSON.stringify(tgLinkPhone(users, row.Phone || row.phone, chatId)));
  if (grant) await grantResults(db, chatId, cn);
  return { row, grant, warn: isNew ? others : [] };
}

// Operator codes in use for Uzbek mobiles; anything else is flagged for a check.
const UZ_MOBILE_CODES = ["20", "33", "50", "55", "77", "87", "88", "90", "91", "93", "94", "95", "97", "98", "99"];
function phoneIssue(v) {
  const d = String(v == null ? "" : v).replace(/\D/g, "");
  if (!d) return "missing";
  if (!(d.length === 9 || (d.length === 12 && d.startsWith("998")))) return "wrong length";
  const n = d.slice(-9);
  if (/^(\d)\1+$/.test(n) || n === "123456789") return "not a real number";
  if (UZ_MOBILE_CODES.indexOf(n.slice(0, 2)) === -1) return "unknown operator code";
  return "";
}

function verifyKeyboard() {
  return {
    keyboard: [[{ text: "📱 Confirm my phone number", request_contact: true }], [{ text: "⬅️ Back to menu" }]],
    resize_keyboard: true,
    one_time_keyboard: true,
  };
}

async function askForPhone(token, chatId, lead) {
  await sendTelegram(token, "sendMessage", {
    chat_id: chatId,
    text: (lead ? lead + "\n\n" : "") +
      "🔒 <b>Confirm it is you</b>\n\n" +
      "Results are private. Press <b>Confirm my phone number</b> below and Telegram will share your own number with us. " +
      "If it is the number you registered with, your results open at once. You only do this one time.",
    parse_mode: "HTML",
    reply_markup: verifyKeyboard(),
  });
}

// Saves a number that Telegram itself vouches for. Returns the chat's record.
async function rememberVerifiedPhone(db, chatId, phone9, name) {
  const rec = await tgRecord(db, chatId);
  rec.p = phone9;
  rec.at = new Date().toISOString();
  rec.n = String(name || "").slice(0, 80);
  await saveTgRecord(db, chatId, rec);
  const users = (await db.get("TelegramUsers", "json")) || {};
  const others = tgChatsForPhone(users, phone9).filter((c) => c !== chatId);
  users[phone9] = [chatId].concat(others); // the proven owner comes first
  await db.put("TelegramUsers", JSON.stringify(users));
  return rec;
}

function uzbekPhone9(v) {
  const d = String(v || "").replace(/\D/g, "");
  return d.length === 12 && d.startsWith("998") ? d.slice(-9) : "";
}

async function botContact(db, token, chatId, env, message) {
  const c = message.contact || {};
  if (!message.from || c.user_id !== message.from.id) {
    await askForPhone(token, chatId, "That is somebody else's contact card, so we can't use it.");
    return;
  }
  const phone9 = uzbekPhone9(c.phone_number);
  if (!phone9) {
    await sendTelegram(token, "sendMessage", {
      chat_id: chatId,
      text: "Your Telegram number is not an Uzbek (+998) number, so we can't match it to a registration.\n\n" +
        "Send your 6-digit candidate number here and we will ask the test centre to open your results.",
      reply_markup: getReplyKeyboard(),
    });
    return;
  }
  const rec = await rememberVerifiedPhone(db, chatId, phone9, [c.first_name, c.last_name].filter(Boolean).join(" "));
  await sendTelegram(token, "sendMessage", {
    chat_id: chatId,
    text: "✅ <b>Number confirmed</b>\n" + escHtml(formatPhoneForSheet(phone9)) + " now belongs to this chat.",
    parse_mode: "HTML",
    reply_markup: getReplyKeyboard(),
  });

  // Website registrations on this number that are still waiting for the bot.
  await purgeExpiredPending(db);
  const waiting = (await readRegistrations(db)).filter((r) => r.Confirmed !== true && normPhone9(r.Phone || r.phone) === phone9);
  for (const r of waiting) await askToConfirmRow(token, chatId, r);

  const access = await chatAccess(db, chatId, rec);
  if (access.withResults.length) await botResults(db, token, chatId, env, access);
}

async function askToConfirmRow(token, chatId, r, changed) {
  const speak = normalizeTimeLabel(r.SpeakingTime);
  await sendTelegram(token, "sendMessage", {
    chat_id: chatId,
    text: (changed ? "🔄 <b>Your registration was changed on the website</b>\nConfirm it to keep the seat.\n\n" : "📝 <b>Is this registration yours?</b>\n\n") +
      "👤 " + escHtml(r.Name || r.name || "") + "\n" +
      "🕒 " + escHtml(String(r.Session || "").replace(/ \(est\.\)$/, "")) + (speak ? " · speaking " + speak : ""),
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: [[
      { text: "✅ Yes, confirm", callback_data: "cf:" + cnOf(r) },
      r.Before ? { text: "Keep my earlier time", callback_data: "nm:" + cnOf(r) } : changed ? { text: "Cancel my seat", callback_data: "cx:" + cnOf(r) } : { text: "Not mine", callback_data: "nm:" + cnOf(r) },
    ]] },
  });
}

// ============================================================
// RESULTS: scores at once from KV, the file from Telegram's own copy
// ============================================================
const DRIVE_RESULTS_URL = "https://script.google.com/macros/s/AKfycbx_2KtfAOmA59QRSaXMFRkq0aa4ovsrjBPLcvFCX8JZSoVHC-oVf0i3dU6ju10KUaxS2w/exec";
const DOC_RECHECK_MS = 10 * 60 * 1000; // a file sent from the copy is compared with Drive this often
const DOC_HTML_TTL_S = 14 * 24 * 3600;

function normResultRow(r, cn) {
  const pick = (a) => formatCommaScore(r[a] || r[a + "BandScore"] || r[a.toLowerCase()]);
  const n = {
    CandidateNumber: cn || String(r.CandidateNumber || r.candidateNumber || r.candidate_number || "").trim(),
    Name: r.Name || r.name || r.student_name || "Candidate",
    Listening: pick("Listening"), Reading: pick("Reading"), Writing: pick("Writing"),
    Speaking: pick("Speaking"), Overall: pick("Overall"),
    TestID: r.TestID || r.testId || "Mock_Exam",
    Timestamp: r.Timestamp || r.timestamp || "",
  };
  if (n.Overall === "-") n.Overall = overallOf({ listening: n.Listening, reading: n.Reading, writing: n.Writing, speaking: n.Speaking });
  return n;
}

function hasAnyScore(r) {
  return SCORE_FIELDS.some((f) => { const v = formatCommaScore(r[f]); return v !== "-" && !/^(none|pending|n\/a)$/i.test(v); });
}

function latestRowOf(rows, cn) {
  return rows.filter((r) => String(r.CandidateNumber || "").trim() === cn && hasAnyScore(r))
    .sort((a, b) => rowTime(b) - rowTime(a))[0] || null;
}

function resultMessage(row, title) {
  const n = normResultRow(row);
  const lrOnly = n.Writing === "-" && n.Speaking === "-";
  const line = (icon, label, v) => icon + " " + label + ": <b>" + escHtml(v === "-" ? "not marked yet" : v) + "</b>\n";
  const when = rowTime(row) ? fmtDayMonth(rowTime(row)) : "";
  return "📊 <b>" + (title || (lrOnly ? "Listening and Reading results" : "Your mock test results")) + "</b>\n\n" +
    "👤 " + escHtml(n.Name) + "\n🆔 <code>" + escHtml(n.CandidateNumber) + "</code>" + (when ? " · " + when : "") + "\n\n" +
    line("🎧", "Listening", n.Listening) + line("📖", "Reading", n.Reading) +
    (lrOnly ? "" : line("✍️", "Writing", n.Writing) + line("🗣", "Speaking", n.Speaking) +
      (n.Overall !== "-" ? "\n⭐ Overall band: <b>" + escHtml(n.Overall) + "</b>" : ""));
}

// One candidate's fresh marks from the teacher's sheet; writes only on a change.
async function refreshScores(env, db, cn) {
  if (!gasUrl(env)) return null;
  const gas = await readResultsSheet(env, db);
  if (!gas.ok || !Array.isArray(gas.body)) return null;
  const mine = (await withSiteMarks(db, gas.body)).map((r) => normResultRow(r)).filter((r) => r.CandidateNumber === cn);
  if (!mine.length) return null;
  let list = await db.get("Results", "json");
  if (!Array.isArray(list)) list = [];
  let dirty = false;
  for (const r of mine) {
    const i = list.findIndex((x) => String(x.CandidateNumber || "").trim() === cn && (!x.TestID || String(x.TestID) === String(r.TestID)));
    const next = i >= 0 ? Object.assign({}, list[i], r) : r;
    if (i >= 0 && JSON.stringify(next) === JSON.stringify(list[i])) continue;
    if (i >= 0) list[i] = next; else list.push(next);
    dirty = true;
  }
  if (dirty) {
    await db.put("Results", JSON.stringify(list));
    await recordHistory(db, mine);
  }
  return latestRowOf(mine, cn);
}

async function uploadDocument(token, chatId, name, html, caption) {
  const form = new FormData();
  form.append("chat_id", String(chatId));
  form.append("document", new Blob([html], { type: "text/html" }), name);
  form.append("caption", caption);
  const resp = await fetch("https://api.telegram.org/bot" + token + "/sendDocument", { method: "POST", body: form });
  return resp.json();
}

// undefined = Drive did not answer, null = no file there yet.
async function latestDriveFile(env, cn, near) {
  const res = await gasCall(env, { action: "search", candidateNumber: cn }, env.RESULTS_UPLOAD_URL || DRIVE_RESULTS_URL);
  if (!res.ok || !res.body) return undefined;
  const files = Array.isArray(res.body.files) ? res.body.files.slice() : [];
  const t = (f) => new Date(f.created || f.createdTime || f.modifiedDate || f.date || 0).getTime();
  // `near`: the document of the test handed in at that moment, when the candidate took several.
  files.sort((a, b) => (near ? Math.abs(t(a) - near) - Math.abs(t(b) - near) : t(b) - t(a)));
  return files[0] || null;
}

async function driveHtml(env, id) {
  const res = await gasCall(env, { action: "getFile", fileId: id }, env.RESULTS_UPLOAD_URL || DRIVE_RESULTS_URL);
  return res.ok && res.body && res.body.html ? res.body : null;
}

// doc:<cn> = {id: Drive file, name, tg: Telegram's file_id, html: 1 when a copy
// waits in dochtml:<cn>, at: last look at Drive}. Returns "sent" | "none" | "error".
async function deliverDocument(db, token, chatId, env, cn) {
  const cache = (await db.get("doc:" + cn, "json")) || {};
  const caption = "📄 Result document · candidate " + cn;
  let shown = "";
  const own = (await papersOf(env, [cn]))[0];
  if (own) { // kept here: made and sent at once, and from Telegram's own copy the next time
    const id = "own:" + own.key + ":" + own.at;
    if (cache.tg && cache.id === id) {
      const r = await sendTelegram(token, "sendDocument", { chat_id: chatId, document: cache.tg, caption });
      if (r && r.ok) return "sent";
    }
    const file = await paperFile(env, own.key);
    if (file) return (await sendFresh(file.html, file.name, id, caption)) ? "sent" : "error";
  }
  if (cache.tg) {
    const r = await sendTelegram(token, "sendDocument", { chat_id: chatId, document: cache.tg, caption });
    if (r && r.ok) shown = cache.id;
  }
  if (!shown && cache.html) {
    const html = await db.get("dochtml:" + cn);
    if (html) shown = await sendFresh(html, cache.name, cache.id, caption);
  }
  if (shown && Date.now() - (cache.at || 0) < DOC_RECHECK_MS) return "sent";

  if (!shown) await sendTelegram(token, "sendChatAction", { chat_id: chatId, action: "upload_document" }, 0);
  const file = await latestDriveFile(env, cn);
  if (file === undefined) return shown ? "sent" : "error";
  if (file === null) return shown ? "sent" : "none";
  if (file.id === shown) {
    await db.put("doc:" + cn, JSON.stringify(Object.assign(await db.get("doc:" + cn, "json") || {}, { at: Date.now() })));
    return "sent";
  }
  const data = await driveHtml(env, file.id);
  if (!data) return shown ? "sent" : "error";
  const ok = await sendFresh(data.html, data.name || file.name, file.id, shown ? "🔄 Updated result document · candidate " + cn : caption);
  return ok || shown ? "sent" : "error";

  async function sendFresh(html, name, id, text) {
    const r = await uploadDocument(token, chatId, name || "IELTS_Result_" + cn + ".html", html, text);
    if (!r || !r.ok) { console.error("Result file refused", r && r.description); return ""; }
    const fid = r.result && r.result.document && r.result.document.file_id;
    await db.put("doc:" + cn, JSON.stringify({ id, name, tg: fid || "", at: Date.now() }));
    if (fid && cache.html) await db.delete("dochtml:" + cn);
    return id;
  }
}

// Fetch result files from Drive before anyone asks, so the first request is quick
// too. Returns false when Drive did not answer.
async function warmResultDoc(env, db, cn) {
  if ((await papersOf(env, [cn])).length) return true; // kept here, nothing to fetch
  const cache = (await db.get("doc:" + cn, "json")) || {};
  const file = await latestDriveFile(env, cn);
  if (file === undefined) return false;
  if (file === null || file.id === cache.id) {
    if (!cache.id) await db.put("doc:" + cn, JSON.stringify({ none: 1, at: Date.now() }));
    return true;
  }
  const data = await driveHtml(env, file.id);
  if (!data) return false;
  await db.put("dochtml:" + cn, data.html, { expirationTtl: DOC_HTML_TTL_S });
  await db.put("doc:" + cn, JSON.stringify({ id: file.id, name: data.name || file.name, html: 1, at: Date.now() }));
  return true;
}

async function warmResultDocs(env, db, limit) {
  const since = Date.now() - 7 * 24 * 3600_000;
  const rows = (await allResultRows(db)).filter((r) => rowTime(r) > since).sort((a, b) => rowTime(b) - rowTime(a));
  const cns = rows.map((r) => String(r.CandidateNumber || "").trim()).filter((v, i, a) => isCandidateNumber(v) && a.indexOf(v) === i);
  const here = new Set((await papersOf(env, cns)).map((p) => p.cn));
  let done = 0;
  for (const cn of cns) {
    if (done >= limit) break;
    if (here.has(cn)) continue;
    const cache = (await db.get("doc:" + cn, "json")) || {};
    if (cache.id || (cache.none && Date.now() - cache.at < 6 * 3600_000)) continue;
    done++;
    if (!(await warmResultDoc(env, db, cn))) break; // the next run tries again
  }
  return done;
}

// Callers must have checked that this chat may see cn.
async function deliverResult(db, token, chatId, env, cn) {
  const known = latestRowOf(await allResultRows(db), cn);
  let text = known ? resultMessage(known) : "⏳ Looking for your result…";
  const more = { inline_keyboard: await pageButton(env, "📈 Stats and progress") };
  const first = await sendTelegram(token, "sendMessage", { chat_id: chatId, text, parse_mode: "HTML", reply_markup: known ? more : { inline_keyboard: [] } });
  const msgId = first && first.result && first.result.message_id;
  const change = async (next) => {
    if (next === text) return;
    text = next;
    const r = msgId && (await sendTelegram(token, "editMessageText", { chat_id: chatId, message_id: msgId, text, parse_mode: "HTML", reply_markup: more }));
    if (!r || !r.ok) await sendTelegram(token, "sendMessage", { chat_id: chatId, text, parse_mode: "HTML", reply_markup: more });
  };
  let fresh = null;
  const [, doc] = await Promise.all([
    refreshScores(env, db, cn).then(async (row) => { fresh = row; if (row) await change(resultMessage(row)); }).catch((e) => console.error("score refresh failed", String(e))),
    deliverDocument(db, token, chatId, env, cn).catch((e) => { console.error("result file failed", String(e)); return "error"; }),
  ]);
  if (known || fresh) {
    if (doc === "none") await sendTelegram(token, "sendMessage", { chat_id: chatId, text: "The result document is not ready yet. Please try again later." });
    if (doc === "error") await sendTelegram(token, "sendMessage", { chat_id: chatId, text: "The result document could not be loaded just now. Please try again in a few minutes." });
  } else if (doc === "sent") {
    await change("📄 Your result document is below. Band scores will appear here after marking.");
  } else {
    await change(doc === "error"
      ? "Results could not be loaded just now. Please try again in a few minutes."
      : "📭 No results yet for candidate <code>" + escHtml(cn) + "</code>. We will message you here when they are ready.");
  }
}

// My results. With several numbers the newest opens and the others are buttons.
async function botResults(db, token, chatId, env, known) {
  const access = known || (await chatAccess(db, chatId));
  if (access.cns.length === 0) {
    if (!access.rec.p) return askForPhone(token, chatId);
    await sendTelegram(token, "sendMessage", {
      chat_id: chatId,
      text: "No candidate is registered with your number " + escHtml(formatPhoneForSheet(access.rec.p)) + ".\n\n" +
        "Registered with another phone? Send your 6-digit candidate number here and we will ask the test centre to open your results.",
      reply_markup: getReplyKeyboard(),
    });
    return;
  }
  await deliverResult(db, token, chatId, env, access.cns[0]);
  const rest = access.withResults.filter((cn) => cn !== access.cns[0]).slice(0, 10);
  const buttons = rest.map((cn) => [{ text: (access.dir[cn] && access.dir[cn].name ? access.dir[cn].name + " · " : "") + cn, callback_data: "res:" + cn }]);
  // Grants alone may miss older tests taken under the same phone.
  if (!access.rec.p) buttons.push([{ text: "🔎 Find my earlier tests", callback_data: "vp" }]);
  if (buttons.length) {
    await sendTelegram(token, "sendMessage", {
      chat_id: chatId, text: rest.length ? "Earlier results:" : "Took a test with us before?",
      reply_markup: { inline_keyboard: buttons },
    });
  }
}

async function botRequestResultByCandidate(db, token, chatId, env, cn) {
  const access = await chatAccess(db, chatId);
  if (access.cns.indexOf(cn) !== -1) return deliverResult(db, token, chatId, env, cn);
  if (!access.rec.p) return askForPhone(token, chatId);
  // The same answer whether or not the number exists.
  await sendTelegram(token, "sendMessage", {
    chat_id: chatId,
    text: "🔒 Candidate number <code>" + escHtml(cn) + "</code> is not registered to your phone number, so we can't open it here.\n\n" +
      "If it is yours and you registered with another phone, ask the test centre to give you access.",
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: [[{ text: "Ask the test centre", callback_data: "ra:" + cn }]] },
  });
}

async function botResultLink(db, token, chatId, env, linkToken) {
  const rec = await db.get("rl:" + linkToken, "json");
  if (!rec || !isCandidateNumber(rec.cn)) {
    await sendTelegram(token, "sendMessage", {
      chat_id: chatId, text: "This results link was already used or has expired. Ask the test centre for a new one.", reply_markup: getReplyKeyboard(),
    });
    return;
  }
  await db.delete("rl:" + linkToken);
  await grantResults(db, chatId, rec.cn);
  await sendTelegram(token, "sendMessage", { chat_id: chatId, text: "🔓 Your results are now open in this chat.", reply_markup: getReplyKeyboard() });
  await deliverResult(db, token, chatId, env, rec.cn);
}

// ============================================================
// BOT SETUP, ADMINS, REGISTRATION BUTTONS
// ============================================================
const SETUP_VERSION = 3;
const BOT_USERNAME = "ajmockbot";

// Telegram repeats this value in a header on every update, so nobody else can
// post a forged update (e.g. a contact card with another person's number).
// Without TELEGRAM_WEBHOOK_SECRET it is derived from the bot token.
async function webhookSecret(env) {
  if (env.TELEGRAM_WEBHOOK_SECRET) return env.TELEGRAM_WEBHOOK_SECRET;
  return toHex(await hmacSha256("mock-webhook", env.BOT_TOKEN || "")).slice(0, 48);
}

async function hmacSha256(key, message) {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", typeof key === "string" ? enc.encode(key) : key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(message)));
}
function toHex(bytes) {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}
function sameText(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Webhook (with the secret), command list and the Register button by the input box.
async function setupBot(env, origin) {
  const token = env.BOT_TOKEN;
  const hook = await sendTelegram(token, "setWebhook", {
    url: origin + "/bot",
    secret_token: await webhookSecret(env),
    allowed_updates: ["message", "callback_query"],
  });
  const problems = [];
  if (!hook || !hook.ok) problems.push("Webhook: " + ((hook && hook.description) || "no answer"));
  const cmds = await sendTelegram(token, "setMyCommands", { commands: [
    { command: "register", description: "Register for the mock test" },
    { command: "status", description: "My registration" },
    { command: "results", description: "My results" },
    { command: "login", description: "Sign in to the website" },
    { command: "location", description: "Where the test takes place" },
    { command: "rules", description: "Test day rules" },
    { command: "help", description: "What this bot can do" },
  ] });
  if (!cmds || !cmds.ok) problems.push("Commands: " + ((cmds && cmds.description) || "no answer"));
  const menu = await sendTelegram(token, "setChatMenuButton", { menu_button: { type: "web_app", text: "Register", web_app: { url: origin + "/mini" } } });
  if (!menu || !menu.ok) problems.push("Menu button: " + ((menu && menu.description) || "no answer"));
  const state = { v: SETUP_VERSION, origin, at: new Date().toISOString(), hook: !!(hook && hook.ok), problems };
  await env.MOCK_DB.put("BotSetup", JSON.stringify(state));
  return state;
}

// Decides what to do with a POST on /bot. An unsigned update means Telegram has
// not been given the secret yet: register the webhook again and answer 503, and
// Telegram repeats the same update, now signed. At most once in ten minutes, so
// strangers posting here cannot trigger it over and over.
async function checkWebhookCall(request, env, origin) {
  const given = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
  if (sameText(given, await webhookSecret(env))) return "ok";
  if (env.TELEGRAM_WEBHOOK_SECRET || !env.BOT_TOKEN || !env.MOCK_DB) return "refuse";
  const state = (await env.MOCK_DB.get("BotSetup", "json")) || {};
  if (state.at && Date.now() - Date.parse(state.at) < (state.hook ? 10 : 1) * 60 * 1000) return "refuse";
  const done = await setupBot(env, state.origin || origin);
  return done.hook ? "retry" : "refuse";
}

// First update after a release that changed the commands or buttons.
async function ensureBotSetup(env, origin) {
  if (!env.BOT_TOKEN || !env.MOCK_DB) return;
  const state = (await env.MOCK_DB.get("BotSetup", "json")) || {};
  if (state.v === SETUP_VERSION) return;
  await setupBot(env, state.origin || origin);
}

async function appOrigin(env) {
  if (env.__origin) return env.__origin;
  const state = (await env.MOCK_DB.get("BotSetup", "json")) || {};
  return state.origin || "";
}

function adminIdsOf(settings) {
  let extra = [];
  try { extra = JSON.parse((settings && settings.admin_chat_ids) || "[]"); } catch (e) {}
  return [ADMIN_TELEGRAM_ID].concat(Array.isArray(extra) ? extra.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0) : [])
    .filter((v, i, a) => a.indexOf(v) === i);
}

async function readSettings(db) {
  const s = await db.get("Settings", "json");
  return s && typeof s === "object" ? s : {};
}

async function tellAdmins(env, text, markup) {
  if (!env.BOT_TOKEN) return 0;
  let ok = 0;
  for (const id of adminIdsOf(await readSettings(env.MOCK_DB))) {
    try {
      const r = await sendTelegram(env.BOT_TOKEN, "sendMessage", Object.assign({ chat_id: id, text, parse_mode: "HTML", disable_web_page_preview: true }, markup ? { reply_markup: markup } : {}));
      if (r && r.ok) ok++;
    } catch (e) {}
  }
  return ok;
}

// ---- What candidates were sent, for the admins ----
// One message for the same text to many people: a full example and everybody who got it.
// Answers to a button the candidate pressed, sign-in codes and links are not copied.
function sentCopies(db, token) {
  const kinds = new Map();
  const self = {
    // `person` is a registration row or {name, cn}; `o`: phone (shown), buttons (reply_markup),
    // skip (admins who have the text already), loud (rings; the others arrive silently)
    add(what, text, person, o) {
      const k = kinds.get(what) || { text, people: [], buttons: "", phone: "", loud: false, skip: [], n: 0 };
      kinds.set(what, k);
      k.n++;
      const p = person && { name: String(person.Name || person.name || ""), cn: person.cn || cnOf(person) };
      if (p && (p.name || p.cn)) k.people.push(p);
      if (o && o.phone) k.phone = o.phone;
      if (o && o.skip) k.skip = o.skip;
      if (o && o.loud) k.loud = true;
      const rows = (o && o.buttons && o.buttons.inline_keyboard) || [];
      if (!k.buttons) k.buttons = [].concat(...rows).map((b) => b.text).join(" · ");
    },
    // Never throws: the candidates have their message already.
    async send() {
      if (!token || !kinds.size) return;
      const list = [...kinds];
      kinds.clear();
      try {
        const settings = await readSettings(db);
        if (settings.notify_admin_copies === "no") return;
        for (const [what, k] of list) {
          const who = k.people.slice(0, 40).map((p) => escHtml(p.name) + (p.cn ? " · <code>" + escHtml(p.cn) + "</code>" : ""));
          const many = k.n > 1;
          const head = "👁 <b>" + escHtml(what) + "</b>\n" + (many ? "Sent to " + k.n + " people" + (who.length ? ":\n• " + who.join("\n• ") + (k.people.length > 40 ? "\n… and " + (k.people.length - 40) + " more" : "") : "")
            : "Sent to " + (who[0] || "a candidate") + (k.phone ? "\n" + escHtml(k.phone) : "")) +
            (many && k.people.length ? "\n\n<i>What the first one got, the others with their own details:</i>" : "\n\n<i>The message:</i>");
          const foot = k.buttons ? "\n\n<i>Buttons: " + escHtml(k.buttons) + "</i>" : "";
          const whole = head + "\n\n" + k.text + foot;
          const parts = whole.length > 4000 ? [head, k.text] : [whole];
          await Promise.all(adminIdsOf(settings).filter((id) => k.skip.indexOf(id) === -1).map(async (id) => {
            for (const text of parts) {
              const r = await sendTelegram(token, "sendMessage", { chat_id: id, text, parse_mode: "HTML", disable_web_page_preview: true, disable_notification: !k.loud });
              if (!r || !r.ok) console.error("Copy for an admin not sent", (r && r.description) || "");
            }
          }));
        }
      } catch (e) { console.error("Copies for the admins not sent", String(e)); }
    },
  };
  return self;
}
async function sendCopy(db, token, what, text, person, o) {
  const c = sentCopies(db, token);
  c.add(what, text, person, o);
  await c.send();
}

function fmtDayMonth(ms) {
  const d = new Date(ms + UZT_OFFSET_MS);
  return d.getUTCDate() + " " + MONTHS[d.getUTCMonth()] + " " + d.getUTCFullYear();
}

function testDateLabel(settings) {
  const t = Date.parse(testAnchor(settings));
  return Number.isFinite(t) ? fmtDayMonth(t) : "";
}

function testWeekday(settings) {
  const t = Date.parse(testAnchor(settings));
  return Number.isFinite(t) ? ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][new Date(t + UZT_OFFSET_MS).getUTCDay()] : "";
}

// Whole days between today and the test day, both in Tashkent time.
function daysUntilTest(settings, nowMs) {
  const t = Date.parse(testAnchor(settings));
  if (!Number.isFinite(t)) return null;
  const day = (ms) => Math.floor((ms + UZT_OFFSET_MS) / 86400_000);
  return day(t) - day(nowMs || Date.now());
}

function whenPhrase(settings, nowMs) {
  const n = daysUntilTest(settings, nowMs);
  if (n === null) return "coming up";
  return n <= 0 ? "TODAY" : n === 1 ? "TOMORROW" : "in " + n + " days";
}

// {when} follows the real date. Texts saved before {when} existed say "tomorrow".
function reminderHeader(template, name, when) {
  const hasWhen = /\{when\}/.test(template);
  const text = applyBotVars(template, { name: escHtml(name), when });
  return hasWhen || when === "TOMORROW" ? text : text.replace(/\btomorrow\b/gi, () => when);
}

function registrationText(reg, settings, botTexts, prefix) {
  return formatStudentNotification(
    reg.Name || reg.name || "Student", reg.Session || reg.session || "", reg.ExamType || reg.examtype || "",
    reg.SpeakingTime || reg.speakingtime || "", reg.MainTime || reg.maintime || "", testDateLabel(settings),
    reg.School || reg.school || "", prefix || "", false, cnOf(reg), botTexts, buildRegularCtx(settings)
  ).trim();
}

async function appButton(env, text, query) {
  const origin = await appOrigin(env);
  return origin ? { text, web_app: { url: origin + "/mini" + (query || "") } } : null;
}
// The person's own page (stats, progress) in Telegram's window: it opens on mobile networks that
// cut the browser's way to the site.
async function pageButton(env, text) {
  const origin = await appOrigin(env);
  return origin ? [[{ text, web_app: { url: origin + "/me" } }]] : [];
}

async function seatsOfChat(db, chatId) {
  const users = (await db.get("TelegramUsers", "json")) || {};
  return regsOfChat(await readRegistrations(db), chatId, await tgRecord(db, chatId), users);
}

async function botRegister(db, token, chatId, env) {
  const settings = await readSettings(db);
  const closed = registrationClosed(settings);
  const button = await appButton(env, closed ? "Open" : "📝 Open registration");
  const label = testDateLabel(settings);
  const seats = closed ? [] : await seatsOfChat(db, chatId);
  await sendTelegram(token, "sendMessage", {
    chat_id: chatId,
    text: closed
      ? "Registration for this test is closed. You can still see your place and results."
      : seats.length
      ? "✅ <b>You already have a seat</b>\n" + (label ? "📅 " + escHtml(label) + "\n" : "") + "\n" +
        seats.map((r) => "👤 " + escHtml(r.Name || r.name || "Student") + ", candidate number <code>" + escHtml(cnOf(r)) + "</code>").join("\n") +
        "\n\nOpen registration to change the time or to register another person."
      : "📝 <b>Mock test registration</b>\n" + (label ? "📅 " + escHtml(label) + "\n" : "") +
        "\nChoose your session and speaking time, check the details, and your seat is confirmed straight away.",
    parse_mode: "HTML",
    reply_markup: button ? { inline_keyboard: [[button]] } : getReplyKeyboard(),
  });
}

function registrationClosed(settings, nowMs) {
  const t = Date.parse(String((settings && settings.deadline) || ""));
  return Number.isFinite(t) && (nowMs || Date.now()) > t;
}

async function removeRegistration(db, cn) {
  const regs = await readRegistrations(db);
  const row = regs.find((r) => cnOf(r) === cn);
  if (!row) return null;
  await db.put("Registrations", JSON.stringify(regs.filter((r) => r !== row)));
  return row;
}

async function setRowFields(db, cn, fields) {
  const regs = await readRegistrations(db);
  const row = regs.find((r) => cnOf(r) === cn);
  if (!row) return null;
  Object.assign(row, fields);
  await db.put("Registrations", JSON.stringify(regs));
  return row;
}

async function confirmFromChat(db, token, chatId, env, cn) {
  const linked = await linkRowToChat(db, cn, chatId);
  if (!linked) return null;
  const settings = await readSettings(db);
  const botTexts = await loadBotTexts(db);
  const text = "✅ <b>Registration confirmed!</b>\n\n" + registrationText(linked.row, settings, botTexts, botTexts.bot_text_registration_success_prefix);
  await sendTelegram(token, "sendMessage", {
    chat_id: chatId, text,
    parse_mode: "HTML", disable_web_page_preview: true, reply_markup: getReplyKeyboard(),
  });
  for (const other of linked.warn) {
    const warning = "ℹ️ Another Telegram account was linked to the registration of <b>" + escHtml(linked.row.Name || "") + "</b>. " +
      "It does not see your results. If this was not you, tell the test centre.";
    await sendTelegram(token, "sendMessage", { chat_id: other, text: warning, parse_mode: "HTML" });
    await sendCopy(db, token, "Another account linked", warning, linked.row);
  }
  await announceRegistration(env, settings, linked.row, "New registration", text);
  return linked.row;
}

async function announceRegistration(env, settings, row, title, text) {
  if (settings.notify_admin_copies !== "no") return sendCopy(env.MOCK_DB, env.BOT_TOKEN, title, text, row, { phone: formatPhoneForSheet(row.Phone), loud: settings.notify_admin_registrations === "yes" });
  if (settings.notify_admin_registrations !== "yes") return;
  const speak = normalizeTimeLabel(row.SpeakingTime);
  await tellAdmins(env, "🆕 <b>" + title + "</b>\n" + escHtml(row.Name || "") + " · <code>" + cnOf(row) + "</code>\n" +
    escHtml(String(row.Session || "").replace(/ \(est\.\)$/, "")) + (speak ? " · speaking " + speak : "") + "\n" + escHtml(formatPhoneForSheet(row.Phone)));
}

// A freed seat matters to the admins even when registration notices are off.
async function announceCancel(env, row) {
  const copy = (await readSettings(env.MOCK_DB)).notify_admin_copies === "no" ? "" : "\n\n<i>They received:</i>\n\n" + (await loadBotTexts(env.MOCK_DB)).bot_text_cancellation;
  await tellAdmins(env, "❌ <b>Seat cancelled by the candidate</b>\n" + escHtml(row.Name || "") + " · <code>" + cnOf(row) + "</code>\n" +
    escHtml(String(row.Session || "").replace(/ \(est\.\)$/, "")) + "\n" + escHtml(formatPhoneForSheet(row.Phone)) + copy);
}

// Buttons under messages. Every action checks again who is pressing it.
async function handleCallback(db, token, env, q) {
  const chatId = q.message && q.message.chat && q.message.chat.id;
  const msgId = q.message && q.message.message_id;
  const m = String(q.data || "").match(/^([a-z]{2,4})(?::(.*))?$/);
  const answer = (text, alert) => sendTelegram(token, "answerCallbackQuery", Object.assign({ callback_query_id: q.id }, text ? { text, show_alert: !!alert } : {}), 0);
  if (!chatId || !m || (q.message.chat.type && q.message.chat.type !== "private")) return answer();
  const act = m[1];
  const arg = m[2] || "";
  const replace = (text) => sendTelegram(token, "editMessageText", { chat_id: chatId, message_id: msgId, text, parse_mode: "HTML", disable_web_page_preview: true });

  if (act === "ad" || act === "ga" || act === "gn") {
    if (adminIdsOf(await readSettings(db)).indexOf(q.from.id) === -1) return answer("For admins only.", true);
    await answer();
    return act === "ad" ? adminBotAction(db, token, env, chatId, arg, replace) : adminAccessAnswer(db, token, env, act, arg, replace, q.message.text || "");
  }

  if (act === "vp") { await answer(); return askForPhone(token, chatId); }

  if (act === "res") {
    const access = await chatAccess(db, chatId);
    if (access.cns.indexOf(arg) === -1) return answer("You can't open this result.", true);
    await answer();
    return deliverResult(db, token, chatId, env, arg);
  }

  if (act === "ra") {
    await answer();
    const key = "ask:" + chatId;
    const asked = Number(await db.get(key)) || 0;
    if (asked >= 3) return replace("You have already asked three times. Please contact the test centre.");
    await db.put(key, String(asked + 1), { expirationTtl: 6 * 3600 });
    const dir = await candidateDirectory(db);
    const e = dir[arg];
    if (e) {
      const rec = await tgRecord(db, chatId);
      const who = [q.from.first_name, q.from.last_name].filter(Boolean).join(" ");
      await tellAdmins(env, "🔑 <b>Results access request</b>\n\nFrom: " + escHtml(who) + (q.from.username ? " (@" + escHtml(q.from.username) + ")" : "") +
        (rec.p ? "\nProven number: " + escHtml(formatPhoneForSheet(rec.p)) : "") +
        "\n\nWants the results of <code>" + escHtml(arg) + "</code>\nRegistered as: <b>" + escHtml(e.name) + "</b>, " + escHtml(formatPhoneForSheet(e.phone)) +
        "\n\nAllow it only if you are sure this is the candidate. #u" + chatId,
        { inline_keyboard: [[{ text: "✅ Allow", callback_data: "ga:" + arg + ":" + chatId }, { text: "Refuse", callback_data: "gn:" + arg + ":" + chatId }]] });
    }
    return replace("Your request was sent to the test centre. You will get a message here when they answer.");
  }

  // The rest changes a registration of this chat.
  const rec = await tgRecord(db, chatId);
  const mineNow = regsOfChat(await readRegistrations(db), chatId, rec, (await db.get("TelegramUsers", "json")) || {});
  const row = mineNow.find((r) => cnOf(r) === arg);

  if (act === "fw") {
    await answer("Sent");
    const mine = mineNow.map((r) => escHtml(r.Name || "") + " (" + cnOf(r) + ")").join(", ");
    const who = [q.from.first_name, q.from.last_name].filter(Boolean).join(" ");
    for (const id of adminIdsOf(await readSettings(db))) {
      await sendTelegram(token, "copyMessage", { chat_id: id, from_chat_id: chatId, message_id: Number(arg) });
      await sendTelegram(token, "sendMessage", {
        chat_id: id, parse_mode: "HTML",
        text: "✉️ From <b>" + escHtml(who) + "</b>" + (q.from.username ? " @" + escHtml(q.from.username) : "") + (mine ? "\n" + mine : "") +
          "\n<i>Reply to this message to answer.</i> #u" + chatId,
      });
    }
    return replace("✅ Passed on to the test centre. The answer will come here.");
  }

  if (!row) return answer("This registration is no longer active.", true);
  await answer();
  if (act === "cf") {
    await confirmFromChat(db, token, chatId, env, arg);
    return sendTelegram(token, "editMessageReplyMarkup", { chat_id: chatId, message_id: msgId, reply_markup: { inline_keyboard: [] } });
  }
  if (act === "nm") {
    if (row.Confirmed !== true && row.Before) {
      const regs = await readRegistrations(db), mine = regs.find((r) => cnOf(r) === arg);
      if (mine && mine.Before) { seatBack(mine); await db.put("Registrations", JSON.stringify(regs)); }
      return replace("Done. Nothing was changed, the seat you confirmed earlier stays yours.");
    }
    if (row.Confirmed !== true) await removeRegistration(db, arg);
    return replace("Removed. The seat is free again.");
  }
  if (act === "at") {
    await setRowFields(db, arg, { Attending: "yes" });
    return replace("✅ <b>See you at the test!</b>\n\n" + registrationText(row, await readSettings(db), await loadBotTexts(db)));
  }
  if (act === "cx") {
    return sendTelegram(token, "sendMessage", {
      chat_id: chatId, parse_mode: "HTML",
      text: "Cancel the registration of <b>" + escHtml(row.Name || "") + "</b>? The seat goes to someone else.",
      reply_markup: { inline_keyboard: [[{ text: "Cancel my seat", callback_data: "cy:" + arg }, { text: "Keep it", callback_data: "ck:" + arg }]] },
    });
  }
  if (act === "ck") return replace("Your seat is kept.");
  if (act === "cy") {
    // After the deadline the seat can't be resold, but knowing about it still helps.
    await removeRegistration(db, arg);
    await announceCancel(env, row);
    return replace((await loadBotTexts(db)).bot_text_cancellation);
  }
}

async function adminAccessAnswer(db, token, env, act, arg, replace, original) {
  const p = arg.split(":");
  const cn = p[0], chat = Number(p[1]);
  if (!isCandidateNumber(cn) || !chat) return;
  const head = escHtml((original.split("\n\n")[1] || "Results access request") + " · " + cn);
  const person = { cn, name: ((await candidateDirectory(db))[cn] || {}).name };
  if (act === "gn") {
    const text = "The test centre could not confirm your request for candidate " + cn + ". Please contact them directly.";
    await sendTelegram(token, "sendMessage", { chat_id: chat, text });
    await sendCopy(db, token, "Results access refused", text, person);
    return replace(head + "\n\n❌ Refused");
  }
  await grantResults(db, chat, cn);
  const opened = "🔓 The test centre has opened the results of candidate " + cn + " for you.";
  await sendTelegram(token, "sendMessage", { chat_id: chat, text: opened });
  await sendCopy(db, token, "Results access given", opened + "\n\n<i>Then their results and the result document.</i>", person);
  await deliverResult(db, token, chat, env, cn);
  return replace(head + "\n\n✅ Access given");
}

// ---- Admin commands inside the bot ----
function adminMenu() {
  return { inline_keyboard: [
    [{ text: "📊 Numbers", callback_data: "ad:stats" }, { text: "👥 Roster", callback_data: "ad:roster" }],
    [{ text: "🔗 Not on Telegram", callback_data: "ad:unlinked" }, { text: "🔔 Send reminders", callback_data: "ad:remind" }],
    [{ text: "📤 Send new results", callback_data: "ad:results" }],
  ] };
}

function clip(text) {
  return text.length <= 3900 ? text : text.slice(0, text.lastIndexOf("\n", 3850)) + "\n…";
}

async function adminBotAction(db, token, env, chatId, what, replace) {
  const say = (text, markup) => sendTelegram(token, "sendMessage", Object.assign({ chat_id: chatId, text: clip(text), parse_mode: "HTML" }, markup ? { reply_markup: markup } : {}));
  if (what === "stats") return botStats(db, token, chatId);
  if (what === "roster" || what === "unlinked") {
    const list = (await adminRoster(env)).rows.filter((r) => what === "roster" || r.telegram === "none");
    if (!list.length) return say(what === "roster" ? "No registrations yet." : "Everyone is on Telegram ✅");
    const groups = {};
    for (const r of list) (groups[r.session || "No session"] = groups[r.session || "No session"] || []).push(r);
    const line = (r) => (r.speak ? r.speak + "  " : "") + escHtml(r.name) + " <code>" + r.cn + "</code>" +
      (what === "unlinked" ? " " + escHtml(r.phoneLabel) : "") + (r.confirmed ? "" : " ⏳") + (r.attending === "yes" ? " ✅" : "");
    return say((what === "roster" ? "👥 <b>Roster</b> " : "🔗 <b>Not on Telegram</b> ") + "(" + list.length + ")\n" +
      Object.keys(groups).sort().map((g) => "\n<b>" + escHtml(g) + "</b> · " + groups[g].length + "\n" +
        groups[g].sort((a, b) => String(a.speak).localeCompare(String(b.speak))).map(line).join("\n")).join("\n"));
  }
  if (what === "remind") {
    const n = (await adminRoster(env)).rows.filter((r) => r.confirmed && r.telegram !== "none").length;
    return say("Send the test reminder to <b>" + n + "</b> candidate(s) now?", { inline_keyboard: [[{ text: "Send now", callback_data: "ad:remindgo" }, { text: "No", callback_data: "ad:no" }]] });
  }
  if (what === "results") {
    return say("Send band scores to every candidate whose result is new or has changed?", { inline_keyboard: [[{ text: "Send now", callback_data: "ad:resultsgo" }, { text: "No", callback_data: "ad:no" }]] });
  }
  if (what === "no") return replace("Nothing was sent.");
  if (what === "remindgo") {
    await replace("⏳ Sending reminders…");
    return replace(reminderSummary(await sendAllReminders(db, token)));
  }
  if (what === "resultsgo") {
    await replace("⏳ Sending results…");
    let sent = 0, asked = 0, none = 0, left = 1;
    for (let i = 0; i < 8 && left > 0; i++) {
      const r = await pushResults(env, { refresh: i === 0 });
      sent += r.sentCount; asked += r.asked; none = r.noTelegram.length; left = r.remaining;
    }
    return replace("📤 <b>Results sent</b>\n\nSent: <b>" + sent + "</b>\nAsked to confirm their number first: <b>" + asked + "</b>\nNot on Telegram: <b>" + none + "</b>" +
      (left ? "\n\nMore are waiting: press Send new results again." : ""));
  }
}

function reminderSummary(r) {
  if (r.error) return "⚠️ Reminders were not sent: " + escHtml(r.error);
  const names = (t, list) => (list && list.length ? "\n\n" + t + ":\n" + list.slice(0, 20).map((x) => "• " + escHtml(x)).join("\n") + (list.length > 20 ? "\n…and " + (list.length - 20) + " more" : "") : "");
  return "🔔 <b>Reminders sent</b>\n\n📤 Sent: " + r.sent + "\n❌ Failed: " + r.failed + "\n🔗 Not linked: " + r.unlinked + (r.pending ? "\n⏳ Not confirmed yet, skipped: " + r.pending : "") +
    names("Not on Telegram", r.unlinkedNames) + names("Not delivered (bot blocked?)", r.failedNames);
}

async function adminFind(token, env, chatId, query) {
  const q = query.trim().toLowerCase();
  const digits = q.replace(/\D/g, "");
  const rows = (await adminRoster(env)).rows.filter((r) => q &&
    (r.name.toLowerCase().indexOf(q) !== -1 || (digits.length >= 3 && (r.cn.indexOf(digits) !== -1 || r.phone.indexOf(digits.slice(-9)) !== -1))));
  const tg = { verified: "Telegram ✅", linked: "Telegram linked", none: "Not on Telegram" };
  await sendTelegram(token, "sendMessage", {
    chat_id: chatId, parse_mode: "HTML",
    text: !q ? "Type a name, phone or candidate number after /find" : !rows.length ? "Nobody found for “" + escHtml(query.trim()) + "”." :
      clip(rows.slice(0, 10).map((r) => "👤 <b>" + escHtml(r.name) + "</b> <code>" + r.cn + "</code>\n" + escHtml(r.phoneLabel) + (r.phoneIssue ? " ⚠️ " + r.phoneIssue : "") +
        "\n🕒 " + escHtml(r.session) + (r.speak ? " · speaking " + r.speak : "") + "\n" + (r.confirmed ? "Confirmed" : "⏳ Not confirmed") + " · " + tg[r.telegram]).join("\n\n")),
  });
}

async function personOfChat(db, chat) {
  return (await seatsOfChat(db, chat))[0] || { name: "Telegram user " + chat };
}

// An admin's reply to a forwarded question goes back to the person who asked.
async function relayAdminReply(db, token, message) {
  const src = message.reply_to_message;
  const m = src && String(src.text || "").match(/#u(\d+)\s*$/);
  if (!m) return false;
  const to = Number(m[1]);
  await sendTelegram(token, "sendMessage", { chat_id: to, text: "💬 <b>Test centre:</b>", parse_mode: "HTML" });
  const r = await sendTelegram(token, "copyMessage", { chat_id: to, from_chat_id: message.chat.id, message_id: message.message_id });
  await sendTelegram(token, "sendMessage", { chat_id: message.chat.id, text: r && r.ok ? "Answer delivered ✅" : "Not delivered: " + ((r && r.description) || "no answer from Telegram") });
  // The other admins; whoever wrote it has it in front of them.
  if (r && r.ok) await sendCopy(db, token, "Answer to a question", "💬 <b>Test centre:</b>\n" + escHtml(message.text || message.caption || "(a photo or a file)").slice(0, 3500), await personOfChat(db, to), { skip: [message.chat.id] });
  return true;
}

// ============================================================
// ADMIN: roster with Telegram and phone status, one-candidate actions
// ============================================================
async function adminRoster(env) {
  const db = env.MOCK_DB;
  const regs = await readRegistrations(db);
  const users = (await db.get("TelegramUsers", "json")) || {};
  const idx = await tgAccessIndex(db);
  const results = new Set((await allResultRows(db)).filter(hasAnyScore).map((r) => String(r.CandidateNumber || "").trim()));
  const perPhone = {};
  for (const r of regs) { const p = normPhone9(r.Phone || r.phone); perPhone[p] = (perPhone[p] || 0) + 1; }
  const strip = (v) => String(v || "").replace(/ \(est\.\)$/, "");
  const rows = regs.map((r) => {
    const cn = cnOf(r), phone = normPhone9(r.Phone || r.phone);
    return {
      cn, name: String(r.Name || r.name || ""), phone, phoneLabel: formatPhoneForSheet(r.Phone || r.phone),
      phoneIssue: phoneIssue(r.Phone || r.phone), sharedPhone: perPhone[phone] > 1,
      session: strip(r.Session || r.session), speak: strip(r.SpeakingTime || r.speakingtime), examType: String(r.ExamType || r.examtype || ""),
      school: String(r.School || r.school || ""), registeredAt: String(r.Timestamp || ""),
      confirmed: r.Confirmed === true, heldSince: r.Confirmed === true ? "" : String(r.PendingSince || ""),
      attending: String(r.Attending || ""),
      telegram: chatsAllowedFor(idx, cn, phone).length ? "verified" : regChats(users, r).length ? "linked" : "none",
      link: r.LinkToken ? "https://t.me/" + BOT_USERNAME + "?start=" + r.LinkToken : "",
      hasResult: results.has(cn),
    };
  });
  return { ok: true, rows, holdMinutes: await pendingHoldMinutes(db), testDate: testDateLabel(await readSettings(db)) };
}

async function adminCandidateAction(env, body) {
  const db = env.MOCK_DB, token = env.BOT_TOKEN;
  const cn = String((body && body.cn) || "").trim();
  const action = String((body && body.action) || "");
  if (!isCandidateNumber(cn)) return jsonResp({ ok: false, error: "Candidate number needed" }, 400);
  const regs = await readRegistrations(db);
  const row = regs.find((r) => cnOf(r) === cn);
  const users = (await db.get("TelegramUsers", "json")) || {};

  if (action === "results-link") {
    if (!(await candidateDirectory(db))[cn]) return jsonResp({ ok: false, error: "Unknown candidate number" }, 404);
    const t = "r" + newLinkToken().slice(1);
    await db.put("rl:" + t, JSON.stringify({ cn }), { expirationTtl: RESULT_LINK_TTL_S });
    return jsonResp({ ok: true, link: "https://t.me/" + BOT_USERNAME + "?start=" + t }, 200);
  }

  if (action === "send-result") {
    const dir = await candidateDirectory(db);
    const chats = chatsAllowedFor(await tgAccessIndex(db), cn, dir[cn] && dir[cn].phone);
    if (!chats.length) return jsonResp({ ok: false, error: "This candidate has not confirmed their number in the bot. Send them a results link instead." }, 409);
    for (const c of chats) await deliverResult(db, token, c, env, cn);
    const known = latestRowOf(await allResultRows(db), cn);
    await sendCopy(db, token, "Results sent", (known ? resultMessage(known) : "The results that are ready so far.") + "\n\n<i>And the result document, if there is one.</i>", { cn, name: dir[cn] && dir[cn].name });
    return jsonResp({ ok: true, sent: chats.length }, 200);
  }

  if (action === "update") {
    const name = String(body.name === undefined ? "" : body.name).trim().replace(/\s+/g, " ").slice(0, 120);
    const phone = body.phone === undefined ? "" : normPhone9(body.phone);
    if (body.phone !== undefined && phone.length !== 9) return jsonResp({ ok: false, error: "The phone needs 9 digits after +998" }, 400);
    const ledger = (await db.get("CandidateLedger", "json")) || {};
    if (!row && !ledger[cn]) return jsonResp({ ok: false, error: "Candidate not found" }, 404);
    if (row) {
      if (name) row.Name = name;
      if (phone) row.Phone = "998" + phone;
      if (body.school !== undefined) row.School = String(body.school).slice(0, 80);
      await db.put("Registrations", JSON.stringify(regs));
    }
    if (ledger[cn]) {
      if (name) ledger[cn].n = name;
      if (phone) ledger[cn].p = phone;
      await db.put("CandidateLedger", JSON.stringify(ledger));
    }
    return jsonResp({ ok: true }, 200);
  }

  if (!row) return jsonResp({ ok: false, error: "This candidate is not on the current roster" }, 404);

  if (action === "confirm") {
    row.Confirmed = true;
    delete row.Before;
    await db.put("Registrations", JSON.stringify(regs));
    return jsonResp({ ok: true }, 200);
  }

  const chats = regChats(users, row);
  if (action === "cancel") {
    await db.put("Registrations", JSON.stringify(regs.filter((r) => r !== row)));
    if (body.notify !== false && token) {
      const texts = await loadBotTexts(db);
      let ok = false;
      for (const c of chats) { const r = await sendTelegram(token, "sendMessage", { chat_id: c, text: texts.bot_text_cancellation, parse_mode: "HTML" }); if (r && r.ok) ok = true; }
      if (ok) await sendCopy(db, token, "Registration cancelled by the test centre", texts.bot_text_cancellation, row);
    }
    return jsonResp({ ok: true, told: chats.length }, 200);
  }

  if (action === "message" || action === "remind") {
    if (!chats.length) return jsonResp({ ok: false, error: "This candidate has not opened the bot yet" }, 409);
    if (action === "remind") {
      const r = await sendAllReminders(db, token, { only: cn });
      return jsonResp({ ok: r.sent > 0, sent: r.sent, error: r.sent ? undefined : r.error || (r.pending ? "Not confirmed yet" : "Telegram refused the message") }, 200);
    }
    const text = String(body.text || "").trim().slice(0, 3500);
    if (!text) return jsonResp({ ok: false, error: "Type a message" }, 400);
    let sent = 0, error = "";
    const full = "💬 <b>Test centre:</b>\n" + escHtml(text);
    for (const c of chats) {
      const r = await sendTelegram(token, "sendMessage", { chat_id: c, text: full, parse_mode: "HTML" });
      if (r && r.ok) sent++; else error = (r && r.description) || "no answer from Telegram";
    }
    if (sent) await sendCopy(db, token, "Message from the test centre", full, row);
    return jsonResp({ ok: sent > 0, sent, error: sent ? undefined : error }, 200);
  }
  return jsonResp({ ok: false, error: "Unknown action" }, 400);
}

// Sends band scores to the proven chats of each candidate. By default only what
// is new or changed since the last time; {all:true, since} sends everything once.
// Works in batches (the caller repeats while remaining > 0).
const RESULT_BATCH = 20;
async function pushResults(env, opts) {
  const db = env.MOCK_DB, token = env.BOT_TOKEN;
  const o = opts || {};
  let rows = (await db.get("Results", "json")) || [];
  if (!Array.isArray(rows)) rows = [];
  if (o.refresh && gasUrl(env)) {
    const gas = await readResultsSheet(env, db);
    if (gas.ok && Array.isArray(gas.body) && gas.body.length) {
      rows = await withLiveResults(db, gas.body.map((r) => Object.assign({}, r, normResultRow(r))));
      await db.put("Results", JSON.stringify(rows));
      await recordHistory(db, rows);
    }
  }
  const dir = await candidateDirectory(db);
  const idx = await tgAccessIndex(db);
  const users = mergeTgMaps((await db.get("TelegramUsers", "json")) || {}, (await db.get("TelegramDirectory", "json")) || {});
  const regs = await readRegistrations(db);
  const told = (await db.get("ResultsNotified", "json")) || {};
  const out = { ok: true, sentCount: 0, asked: 0, failed: 0, unchanged: 0, remaining: 0, noTelegram: [], totalProcessed: rows.length };
  const queue = [];
  for (const r of rows) {
    const cn = String(r.CandidateNumber || "").trim();
    if (!isCandidateNumber(cn) || !hasAnyScore(r)) continue;
    const key = cn + "|" + String(r.TestID || "");
    const sig = SCORE_FIELDS.map((f) => formatCommaScore(r[f])).join("/");
    const phone = dir[cn] && dir[cn].phone;
    const proven = chatsAllowedFor(idx, cn, phone);
    const prev = told[key];
    if (prev && prev.f && Date.now() - prev.f < 10 * 60 * 1000) { out.failed++; continue; } // just refused; retry later
    if (o.all ? prev && prev.t >= Number(o.since || 0) : prev && prev.s === sig && !(prev.q && proven.length)) { out.unchanged++; continue; }
    // Never announced and a month old: from before announcements were recorded.
    if (!o.all && !prev && rowTime(r) && Date.now() - rowTime(r) > 30 * 86400_000) { out.unchanged++; continue; }
    const reg = regs.find((x) => cnOf(x) === cn);
    const loose = proven.length ? [] : reg ? regChats(users, reg) : tgChatsForPhone(users, phone).slice(0, 1);
    if (!proven.length && !loose.length) { out.noTelegram.push({ cn, name: String((dir[cn] && dir[cn].name) || r.Name || "") }); continue; }
    queue.push({ r, cn, key, sig, proven, loose, changed: !!prev && !prev.q });
  }
  out.remaining = Math.max(0, queue.length - RESULT_BATCH);
  const copies = sentCopies(db, token), pages = queue.length ? await pageButton(env, "📈 Stats and progress") : [];
  await Promise.all(queue.slice(0, RESULT_BATCH).map(async (it) => {
    let ok = false;
    const msg = it.proven.length
      ? { text: resultMessage(it.r, it.changed ? "Your results were updated" : "Your results are ready"),
          reply_markup: { inline_keyboard: [[{ text: "📄 Get my result document", callback_data: "res:" + it.cn }]].concat(pages) } }
      : { text: "📊 <b>Results are ready</b> for candidate <code>" + it.cn + "</code>.\n\nThey are private: press the button and confirm your phone number to open them.",
          reply_markup: { inline_keyboard: [[{ text: "🔒 Open my results", callback_data: "vp" }]] } };
    for (const c of it.proven.length ? it.proven : it.loose) {
      try {
        const res = await sendTelegram(token, "sendMessage", Object.assign({ chat_id: c, parse_mode: "HTML" }, msg));
        if (res && res.ok) ok = true; else console.error("Result message refused for candidate " + it.cn, res && res.description);
      } catch (e) { console.error("Result message failed for candidate " + it.cn, String(e)); }
    }
    if (!ok) {
      out.failed++;
      told[it.key] = Object.assign({ s: "", t: 0 }, told[it.key], { f: Date.now() });
      return;
    }
    if (it.proven.length) out.sentCount++; else out.asked++;
    copies.add(!it.proven.length ? "Results ready, number not confirmed yet" : it.changed ? "Results updated" : "Results ready", msg.text, { cn: it.cn, name: (dir[it.cn] && dir[it.cn].name) || it.r.Name }, { buttons: msg.reply_markup });
    told[it.key] = { s: it.sig, t: Date.now(), q: it.proven.length ? undefined : 1 };
  }));
  if (queue.length) await db.put("ResultsNotified", JSON.stringify(told));
  await copies.send();
  return out;
}

async function botHealth(env) {
  const token = env.BOT_TOKEN;
  if (!token) return { ok: false, error: "BOT_TOKEN is not set" };
  const quiet = (p) => p.catch(() => null);
  const [info, me] = await Promise.all([quiet(sendTelegram(token, "getWebhookInfo", {}, 0)), quiet(sendTelegram(token, "getMe", {}, 0))]);
  const w = (info && info.result) || {};
  const settings = await readSettings(env.MOCK_DB);
  return {
    ok: !!(me && me.ok), username: (me && me.result && me.result.username) || "",
    webhook: w.url || "", waiting: w.pending_update_count || 0,
    lastError: w.last_error_message ? w.last_error_message + " (" + fmtDayMonth(w.last_error_date * 1000) + ")" : "",
    setup: (await env.MOCK_DB.get("BotSetup", "json")) || null,
    botError: (await env.MOCK_DB.get("bot_last_error", "json")) || null,
    cronError: settings.cron_last_error || "",
    adminIds: adminIdsOf(settings).slice(1), notifyRegistrations: settings.notify_admin_registrations === "yes", copies: settings.notify_admin_copies !== "no",
  };
}

// Private link code from the registration page (/start k…): confirms that one
// registration and links this chat to it.
async function botDeepLinkToken(db, token, chatId, env, linkToken, from) {
  await purgeExpiredPending(db);
  var reg = (await readRegistrations(db)).find(function (r) { return r && r.LinkToken === linkToken; });
  var done = reg && (await confirmFromChat(db, token, chatId, env, cnOf(reg)));
  if (done) await botWayBack(token, chatId, env, from);
  else {
    await sendTelegram(token, "sendMessage", {
      chat_id: chatId,
      text: "❌ This registration link has expired. Press Register below to book your seat here.",
      reply_markup: getReplyKeyboard(),
    });
  }
}

// One message per registration, each with its own buttons.
async function botStatus(db, token, chatId, env) {
  await purgeExpiredPending(db);
  var rec = await tgRecord(db, chatId);
  var users = (await db.get("TelegramUsers", "json")) || {};
  var mine = regsOfChat(await readRegistrations(db), chatId, rec, users);
  if (!mine.length) {
    await sendTelegram(token, "sendMessage", {
      chat_id: chatId,
      text: "You have no active registration in this chat.\n\nPress <b>Register</b> to book a seat." +
        (rec.p ? "" : " Registered on the website already? Use the Telegram button on your registration page, or confirm your number below."),
      parse_mode: "HTML",
      reply_markup: rec.p ? getReplyKeyboard() : verifyKeyboard(),
    });
    return;
  }
  var settings = await readSettings(db);
  var botTexts = await loadBotTexts(db);
  for (var reg of mine) {
    if (reg.Confirmed !== true) { await askToConfirmRow(token, chatId, reg); continue; }
    var row = [];
    var change = !registrationClosed(settings) && String(settings.registration_mode || "").trim() !== "regular"
      ? await appButton(env, "🕒 Change time", "?change=" + cnOf(reg)) : null;
    if (change) row.push(change);
    row.push({ text: "Cancel my seat", callback_data: "cx:" + cnOf(reg) });
    await sendTelegram(token, "sendMessage", {
      chat_id: chatId,
      text: registrationText(reg, settings, botTexts, "📋 <b>Your registration</b>\nReminders are on ✅"),
      parse_mode: "HTML",
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: [row] },
    });
  }
}

// Admin: /stats
async function botStats(db, token, chatId) {
  var roster = await adminRoster({ MOCK_DB: db });
  var n = function (f) { return roster.rows.filter(f).length; };
  var settings = await readSettings(db);
  var days = daysUntilTest(settings);
  var bad = n(function (r) { return r.phoneIssue; });
  await sendTelegram(token, "sendMessage", {
    chat_id: chatId,
    parse_mode: "HTML",
    text:
      "📊 <b>Registrations: " + roster.rows.length + "</b>\n\n" +
      "✅ Confirmed: <b>" + n(function (r) { return r.confirmed; }) + "</b>\n" +
      "⏳ Waiting for confirmation: <b>" + n(function (r) { return !r.confirmed; }) + "</b>\n" +
      "🙋 Said they are coming: <b>" + n(function (r) { return r.attending === "yes"; }) + "</b>\n\n" +
      "📱 Number confirmed in Telegram: <b>" + n(function (r) { return r.telegram === "verified"; }) + "</b>\n" +
      "🔗 Linked only: <b>" + n(function (r) { return r.telegram === "linked"; }) + "</b>\n" +
      "❌ Not on Telegram: <b>" + n(function (r) { return r.telegram === "none"; }) + "</b>\n" +
      (bad ? "⚠️ Phone numbers to check: <b>" + bad + "</b>\n" : "") +
      "\n📅 Test date: <b>" + (testDateLabel(settings) || "not set") + "</b>" + (days !== null && days >= 0 ? " (" + whenPhrase(settings).toLowerCase() + ")" : "") +
      "\n🔔 Last reminder: <b>" + escHtml(settings.reminder_sent || "never") + "</b>",
  });
}

var MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

// Test reminder. opts.only = one candidate number; opts.preview = send one
// example to the admins and to nobody else.
async function sendAllReminders(db, token, opts) {
  var o = opts || {};
  var out = { sent: 0, failed: 0, unlinked: 0, pending: 0, unlinkedNames: [], failedNames: [] };
  if (!token) return Object.assign(out, { error: "No bot token" });
  var settings = await readSettings(db);
  // Regular mode has no test_date, only the arrival time.
  if (!testDateLabel(settings)) return Object.assign(out, { error: "No test/arrival date set" });

  var regs = await readRegistrations(db);
  if (o.only) regs = regs.filter(function (r) { return cnOf(r) === o.only; });
  // "Come tomorrow" is wrong for somebody whose session was removed.
  regs = regs.filter(function (r) { return r.NoSeat !== "session"; }).map(function (r) { return r.NoSeat ? Object.assign({}, r, { SpeakingTime: "", speakingtime: "" }) : r; });
  var users = (await db.get("TelegramUsers", "json")) || {};
  var botTexts = await loadBotTexts(db);
  var when = whenPhrase(settings);

  var messageFor = function (reg) {
    var regular = /^regular\b/i.test(String(reg.Session || ""));
    var header = reminderHeader(regular ? botTexts.bot_text_regular_header : botTexts.bot_text_reminder_header_template, reg.Name || reg.name || "Student", when);
    return formatStudentNotification(
      reg.Name || reg.name || "Student", reg.Session || reg.session || "", reg.ExamType || reg.examtype || "",
      reg.SpeakingTime || reg.speakingtime || "", reg.MainTime || reg.maintime || "", testDateLabel(settings),
      reg.School || reg.school || "", header, true, cnOf(reg), botTexts, buildRegularCtx(settings)
    );
  };
  var buttonsFor = function (reg) {
    var row = reg.Attending === "yes" ? [] : [{ text: "✅ I will be there", callback_data: "at:" + cnOf(reg) }];
    row.push({ text: "I can't come", callback_data: "cx:" + cnOf(reg) });
    return { inline_keyboard: [row] };
  };

  if (o.preview) {
    var sample = regs[0] || { Name: "Sample Candidate", CandidateNumber: "000000", Session: "09:00", ExamType: "Main", SpeakingTime: "12:00", MainTime: "09:00" };
    for (var admin of adminIdsOf(settings)) {
      var pr = await sendTelegram(token, "sendMessage", { chat_id: admin, text: "👁 <i>Preview of the reminder</i>\n\n" + messageFor(sample), parse_mode: "HTML", disable_web_page_preview: true });
      if (pr && pr.ok) out.sent++; else out.failed++;
    }
    return out;
  }

  const CONCURRENCY = 5, copies = sentCopies(db, token);
  for (let i = 0; i < regs.length; i += CONCURRENCY) {
    await Promise.all(regs.slice(i, i + CONCURRENCY).map(async (reg) => {
      const label = String(reg.Name || reg.name || "Student") + " " + cnOf(reg);
      // A held seat that was never confirmed is not a registration yet.
      if (reg.Confirmed !== true) { out.pending++; return; }
      const chats = regChats(users, reg);
      if (!chats.length) { out.unlinked++; out.unlinkedNames.push(label + " " + formatPhoneForSheet(reg.Phone || reg.phone)); return; }
      let ok = false;
      for (const cid of chats) {
        try {
          const res = await sendTelegram(token, "sendMessage", { chat_id: cid, text: messageFor(reg), parse_mode: "HTML", disable_web_page_preview: true, reply_markup: buttonsFor(reg) });
          if (res && res.ok) ok = true;
        } catch (e) {}
      }
      if (ok) { out.sent++; copies.add("Test reminder", messageFor(reg), reg, { buttons: buttonsFor(reg) }); } else { out.failed++; out.failedNames.push(label); }
    }));
  }
  await copies.send();
  return out;
}

// Suggest alarm time: 30 min before the session
function suggestAlarm(session) {
  var m = session.match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  var h = parseInt(m[1]),
    min = parseInt(m[2]);
  min -= 30;
  if (min < 0) {
    min += 60;
    h -= 1;
  }
  if (h < 0) h = 23;
  return (h < 10 ? "0" : "") + h + ":" + (min < 10 ? "0" : "") + min;
}

// Escape HTML entities for Telegram messages
function escHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function getSessionMinutes(label) {
  var p = label.split(":");
  return parseInt(p[0]) * 60 + parseInt(p[1]);
}

function formatMinutesToHHMM(m) {
  var h = Math.floor(m / 60) % 24,
    n = m % 60;
  return (h < 10 ? "0" : "") + h + ":" + (n < 10 ? "0" : "") + n;
}

// ----------------------------------------------------------
// BOT TEXT TEMPLATES (admin-editable via Settings sheet)
// ----------------------------------------------------------
// Every key has a hardcoded fallback so the bot keeps working
// when nothing is configured. Admins edit values via the
// admin Bot tab → PATCH /api/Key/bot_text_* (X-Admin-Hash).

const DEFAULT_BOT_TEXTS = {
  bot_text_welcome:
    "👋 <b>Welcome to the IELTS mock test bot!</b>\n\n" +
    "Here you can book your seat, change your time, get reminders and see your results.",
  bot_text_help:
    "❓ <b>What this bot can do</b>\n\n" +
    "📝 <b>Register</b>: choose a session and speaking time, and book your seat\n" +
    "📋 <b>My registration</b>: your times and candidate number; change or cancel\n" +
    "📊 <b>My results</b>: band scores and the result document, only for your own number\n\n" +
    "Any other question? Just write it here and the bot will offer to pass it to the test centre.",
  bot_text_rules:
    "⚠️ <b>Test Day Rules</b>\n\n" +
    "1️⃣ <b>Bring A sheet of Paper:</b> Bring a clean paper to write your notes\n" +
    "2️⃣ <b>Pencils/Pens:</b> Bring your own pen or pencil.\n" +
    "3️⃣ <b>No Phones:</b> Phones and smartwatches must be set to mute or turned off and handed in.\n" +
    "4️⃣ <b>Late Policy:</b> If you are more than 15 minutes late, you will not be allowed to enter and lose your seat.",
  bot_text_location:
    "📍 <b>Test Center Location</b>\n\n" +
    "We are located at: <b>LOCATION — 24TH SCHOOL BRANCH</b>\n" +
    "🗺️ <a href='https://maps.app.goo.gl/TTibuZHDg4HzDf4E8'>Open in Google Maps</a>\n\n" +
    "<i>Please arrive 10-15 minutes before your scheduled time.</i>",
  // The next two are embedded inside formatStudentNotification — they MUST be
  // single-line HTML to keep the message layout tidy.
  bot_text_location_line:
    "📍 Location: <b>LOCATION — 24TH SCHOOL BRANCH</b> (<a href=\"https://maps.app.goo.gl/TTibuZHDg4HzDf4E8\">Open in Google Maps</a>)",
  bot_text_registration_success_prefix:
    "🎉 <b>Registration Successful!</b>\n\nYou have successfully registered for the mock test.",
  bot_text_registration_updated_prefix:
    "🔄 <b>Registration Updated</b>\n\nYour mock test details were successfully updated!",
  bot_text_cancellation:
    "❌ <b>Registration Cancelled</b>\n\nYour mock test registration has been successfully cancelled. If this was a mistake, please register again.",
  bot_text_reminder_header_template:
    "📋 <b>Mock Test Reminder</b>\n\nHello, {name}! 👋\n\nYour mock test is <b>{when}</b>.",
  bot_text_reminder_tips:
    "💡 <b>Important Tips:</b>\n" +
    "• Arrive 10 minutes early with a pen/pencil and paper.\n" +
    "{alarm}" +
    "\nGood luck! 🍀",
  // Regular-mode templates — used when a registration row has no MainTime/SpeakingTime.
  // Same {name}/{alarm} substitution pattern as the CDI templates.
  bot_text_regular_header:
    "📋 <b>Mock Test Reminder</b>\n\nHello, {name}! 👋\n\nYour mock test is <b>{when}</b>.",
  bot_text_regular_tips:
    "💡 <b>Important Tips:</b>\n" +
    "• Arrive 10 minutes early with your student ID.\n" +
    "{alarm}" +
    "\nGood luck! 🍀",
  // Payment reminder — sent on its own schedule (Settings.payment_reminder).
  // {name} {cn} {test_date} {session} {main_time} {speak_time} are substituted.
  bot_text_payment_reminder:
    "💳 <b>Payment reminder</b>\n\n" +
    "Hello, {name}! 👋\n\n" +
    "Your mock test is on <b>{test_date}</b> and your seat is reserved as " +
    "candidate <b>#{cn}</b>.\n\n" +
    "📅 Session: <b>{session}</b>\n" +
    "🕘 Main test: <b>{main_time}</b>\n" +
    "🎙️ Speaking: <b>{speak_time}</b>\n\n" +
    "Please settle the test fee before the test day to keep your seat. " +
    "If you have already paid or need help, write to us here.",
};

// Read admin overrides from Settings, fall back to defaults. Returns a flat object.
// Safe to call repeatedly — Settings is a single KV blob.
async function loadBotTexts(db) {
  let settings = {};
  try {
    settings = (await db.get("Settings", "json")) || {};
  } catch (e) {}
  const out = {};
  // Stored values shadow defaults, so an old saved venue would otherwise keep
  // appearing in reminders. Retire the previous location wherever it is found.
  const LEGACY_LOCATION = ["ishonch", "bm5euvxhvbffssdy9"];
  for (const k of Object.keys(DEFAULT_BOT_TEXTS)) {
    let v = settings[k];
    if (typeof v === "string" && v.length > 0) {
      if (
        (k === "bot_text_location" || k === "bot_text_location_line") &&
        LEGACY_LOCATION.some((m) => v.toLowerCase().includes(m))
      ) {
        v = "";
      }
    }
    out[k] = typeof v === "string" && v.length > 0 ? v : DEFAULT_BOT_TEXTS[k];
  }
  return out;
}

// Substitute simple {placeholder} tokens. Used for reminder header (carries {name}).
function applyBotVars(template, vars) {
  if (!template) return "";
  return String(template).replace(/\{(\w+)\}/g, function (_, k) {
    return Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : "";
  });
}

// Build the Regular-mode context from Settings KV. Callers pass the result
// into formatStudentNotification so it has the arrival/instructions data
// when dispatching to the Regular template.
function buildRegularCtx(settings) {
  if (!settings) return { arrivalDisplay: "", instructions: "" };
  var arrival = settings.regular_arrival_at || "";
  var arrivalDisplay = "";
  if (arrival) {
    var d = new Date(arrival);
    if (!isNaN(d.getTime())) {
      var dUZT = new Date(d.getTime() + UZT_OFFSET_MS);
      var pad = function (n) { return n < 10 ? "0" + n : "" + n; };
      arrivalDisplay = dUZT.getUTCDate() + " " + MONTHS[dUZT.getUTCMonth()] + " " +
        dUZT.getUTCFullYear() + ", " + pad(dUZT.getUTCHours()) + ":" + pad(dUZT.getUTCMinutes());
    }
  }
  return { arrivalDisplay: arrivalDisplay, instructions: settings.regular_instructions || "" };
}

// Build a Regular-mode notification body. Uses the same {name}/{alarm}
// substitution pattern as CDI but the body is code-driven from event data
// (arrival time + admin instructions + location).
function formatRegularNotification(p) {
  var texts = p.texts || DEFAULT_BOT_TEXTS;
  var locationLine = texts.bot_text_location_line || DEFAULT_BOT_TEXTS.bot_text_location_line;
  var arrivalDisplay = p.regularCtx.arrivalDisplay || "";
  var instructions = p.regularCtx.instructions || "";

  var msg = p.prefixText + "\n\n";
  if (p.candidateNumber) msg += "🆔 Candidate No: <code>" + escHtml(p.candidateNumber) + "</code>\n";
  if (p.name) msg += "👤 Name: <b>" + escHtml(p.name) + "</b>\n";
  if (p.testDateStr) msg += "📅 Date: <b>" + escHtml(p.testDateStr) + "</b>\n";
  if (arrivalDisplay) msg += "🕒 Arrival: <b>" + escHtml(arrivalDisplay) + "</b>\n";
  else if (p.session) msg += "🕒 " + escHtml(p.session) + "\n";
  msg += "\n" + locationLine + "\n";
  if (instructions) msg += "\n📝 " + escHtml(instructions) + "\n";
  if (p.school) msg += "\n🏫 School: " + escHtml(p.school);

  if (p.isReminder) {
    var alarmLine = "";
    // Try to suggest an alarm time from the arrival HH:MM segment (e.g. "Regular @ 09:00").
    var hhmm = /\b(\d{1,2}:\d{2})\b/.exec(arrivalDisplay || p.session || "");
    if (hhmm) {
      var alarm = suggestAlarm(hhmm[1]);
      if (alarm) alarmLine = "• Set an alarm for <b>" + alarm + "</b> so you don't miss it!\n";
    }
    msg += "\n\n" + applyBotVars(texts.bot_text_regular_tips, { alarm: alarmLine });
  }
  return msg;
}

function formatStudentNotification(name, session, examType, speakTime, mainTime, testDateStr, school, prefixText, isReminder, candidateNumber, botTexts, regularCtx) {
  var s = String(session || "").replace(/ \(est\.\)$/, "").trim();
  var et = String(examType || "").trim();
  var st = String(speakTime || "").replace(/ \(est\.\)$/, "").trim();
  var mt = String(mainTime || "").replace(/ \(est\.\)$/, "").trim();

  var texts = botTexts || DEFAULT_BOT_TEXTS;
  var locationLine = texts.bot_text_location_line || DEFAULT_BOT_TEXTS.bot_text_location_line;

  // Shape-based dispatch: a row without explicit Main/Speak times AND a
  // Session that looks like "Regular …" is a Regular registration. Render
  // with the arrival-time/instructions template instead of the CDI schedule.
  var isRegularRow = !mt && !st && /^regular\b/i.test(s);
  if (isRegularRow) {
    return formatRegularNotification({
      name: name,
      session: s,
      testDateStr: testDateStr,
      school: school,
      prefixText: prefixText,
      isReminder: isReminder,
      candidateNumber: candidateNumber,
      texts: texts,
      regularCtx: regularCtx || {},
    });
  }

  var msg = prefixText + "\n\n";
  if (candidateNumber) msg += "🆔 Candidate No: <code>" + escHtml(candidateNumber) + "</code>\n";
  if (name) msg += "👤 Name: <b>" + escHtml(name) + "</b>\n";
  if (testDateStr) msg += "📅 Date: <b>" + escHtml(testDateStr) + "</b>\n";
  msg += "🕒 Session: <b>" + escHtml(s) + "</b>\n";

  if (!st) {
    msg += "📝 Listening, Reading and Writing (no speaking test in this session)\n";
  } else if (et.toLowerCase() === "speaking") {
    msg += "📝 Order: <b>Speaking first</b>, then the main test\n";
    msg += "🎤 Speaking: <b>" + escHtml(st) + "</b>\n";
    if (mt) msg += "📋 Main test: <b>" + escHtml(mt) + "</b>\n";
  } else {
    msg += "📝 Order: <b>Main test first</b>, then speaking\n";
    msg += "🎤 Speaking: <b>" + escHtml(st) + "</b>\n";
  }
  msg += "\n" + locationLine + "\n";

  if (school) msg += "\n🏫 School: " + escHtml(school);

  if (isReminder) {
    var alarmLine = "";
    var alarm = suggestAlarm(et.toLowerCase() === "speaking" && st ? st : s);
    if (alarm) alarmLine = "• Set an alarm for <b>" + alarm + "</b> so you don't miss it!\n";
    msg += "\n\n" + applyBotVars(texts.bot_text_reminder_tips, { alarm: alarmLine });
  }
  return msg;
}

// ============================================================
// ADMIN ROUTES — /api/admin/*
// All routes are gated by the X-Admin-Hash check in handleApi.
// ============================================================

async function handleAdminRoute(request, env, url, subPath, qsParams, ctx) {
  const db = env.MOCK_DB;
  const token = env.BOT_TOKEN;
  const corsHeaders = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
  };
  if (!db) {
    return new Response(JSON.stringify({ error: "DB not bound" }), {
      status: 500,
      headers: corsHeaders,
    });
  }
  const method = request.method;
  let body = null;
  if (["POST", "PATCH"].includes(method)) {
    try {
      body = await request.clone().json();
    } catch (e) {}
  }

  // POST /api/admin/send-results-notifications — band scores to the candidates'
  // chats. Sends what is new or changed; {all:true, since} sends everything once.
  if (subPath === "/admin/send-results-notifications" && method === "POST") {
    if (!token) return jsonResp({ ok: false, error: "Bot token not configured" }, 500);
    const b = body || {};
    return jsonResp(await pushResults(env, { all: b.all === true, since: b.since, refresh: b.refresh !== false }), 200);
  }

  // Who has handed in what, the newest first. The console asks every few seconds.
  if (subPath === "/admin/live" && method === "GET") {
    const titles = Object.fromEntries((await loadCatalog(db)).map((t) => [String(t.id), String(t.title || t.id)]));
    const live = Object.values((await db.get("LiveResults", "json")) || {}).sort((a, b) => liveTime(b) - liveTime(a)).slice(0, 80)
      .map((e) => Object.assign({}, e, { test: titles[e.TestID] || e.TestID, at: new Date(liveTime(e)).toISOString() }));
    return jsonResp({ ok: true, live }, 200);
  }
  if (subPath === "/admin/results" && method === "GET") {
    const dir = await candidateDirectory(db);
    return jsonResp({ ok: true, results: (await resultEntries(db)).slice(0, 2000).map((e) => Object.assign(forPage(e), { name: (dir[e.cn] && dir[e.cn].name) || e.name || "", known: !!dir[e.cn] })) }, 200);
  }
  // One person's tests with their question types, for the window the staff open.
  if (subPath === "/admin/results/person" && method === "GET") {
    const cn = String(url.searchParams.get("cn") || "");
    if (!isCandidateNumber(cn)) return jsonResp({ ok: false, error: "BAD_REQUEST" }, 400);
    return jsonResp({ ok: true, results: await withMarks(env, (await resultsOfPerson(db, await candidateDirectory(db), cn)).slice(0, 40)) }, 200);
  }
  // What a new timetable would do to the seats already taken: {Settings: {…}} as it would be saved.
  if (subPath === "/admin/seatcheck" && method === "POST") {
    const was = await readSettings(db), draft = (body && body.Settings) || {}, next = Object.assign({}, was, draft), regs = await readRegistrations(db);
    holdDay(was, next, regs);
    // Without a draft the question is who doesn't fit right now, whatever the reason.
    const plan = planSeatMoves(regs, was, next, !Object.keys(draft).length || poolSize(next) < poolSize(was));
    return jsonResp({ ok: true, moves: plan.moves, stuck: plan.stuck }, 200);
  }
  if (subPath === "/admin/seatfix" && method === "POST") {
    const now = await readSettings(db);
    if (holdDay(now, now, await readRegistrations(db))) await db.put("Settings", JSON.stringify(now));
    return jsonResp(Object.assign({ ok: true }, await applySeatMoves(env, now, now, true)), 200);
  }
  if (subPath === "/admin/seatnotices" && method === "POST") return jsonResp(Object.assign({ ok: true }, await sendMoveNotices(env)), 200);
  if (subPath === "/admin/roster" && method === "GET") return jsonResp(await adminRoster(env), 200);
  if (subPath === "/admin/candidate" && method === "POST") return adminCandidateAction(env, body);

  if (subPath === "/admin/reminders" && method === "POST") {
    const r = await sendAllReminders(db, token, body && body.preview ? { preview: true } : {});
    return jsonResp(Object.assign({ ok: !r.error }, r), 200);
  }

  if (subPath === "/admin/bot-health" && method === "GET") return jsonResp(await botHealth(env), 200);
  if (subPath === "/admin/bot-setup" && method === "POST") {
    if (!token) return jsonResp({ ok: false, error: "Bot token not configured" }, 500);
    const state = await setupBot(env, url.origin);
    if (!state.problems.length) await db.delete("bot_last_error");
    return jsonResp({ ok: state.problems.length === 0, problems: state.problems }, 200);
  }
  if (subPath === "/admin/bot-admins" && method === "POST") {
    const ids = (Array.isArray(body && body.ids) ? body.ids : []).map(Number)
      .filter((n, i, a) => Number.isSafeInteger(n) && n > 0 && n !== ADMIN_TELEGRAM_ID && a.indexOf(n) === i).slice(0, 20);
    const settings = await readSettings(db);
    settings.admin_chat_ids = JSON.stringify(ids);
    settings.notify_admin_registrations = body && body.notify ? "yes" : "no";
    if (body && body.copies !== undefined) settings.notify_admin_copies = body.copies ? "yes" : "no";
    await db.put("Settings", JSON.stringify(settings));
    return jsonResp({ ok: true, ids }, 200);
  }

  // Everybody with an account, and who of them marks tests.
  if (subPath === "/admin/accounts" && method === "GET") return jsonResp({ ok: true, people: await accountsForAdmin(env) }, 200);
  if (subPath === "/admin/teacher" && method === "POST") {
    const id = Number(body && body.id), on = !!(body && body.on === true);
    if (!Number.isSafeInteger(id)) return jsonResp({ ok: false, error: "Choose an account" }, 400);
    const r = await askAccounts(env, { op: "setteacher", uid: id, on });
    if (r.error) return jsonResp({ ok: false, error: "This account does not exist any more" }, 404);
    let told = false;
    if (on && r.changed && token) {
      const origin = await appOrigin(env);
      try {
        const m = await sendTelegram(token, "sendMessage", {
          chat_id: id, parse_mode: "HTML",
          text: "✏️ <b>You can mark tests now</b>\n\nThe test centre made you a teacher. Your marking page shows every candidate; type the Writing and Speaking bands there, like in the Google Sheet. They are saved by themselves.",
          reply_markup: { inline_keyboard: [[{ text: "Open the marking page", web_app: { url: origin + "/teacher" } }]] },
        });
        told = !!(m && m.ok);
      } catch (e) { console.error("New teacher not told", String(e)); }
    }
    return jsonResp({ ok: true, on, told }, 200);
  }

  // Dated copies (see backup.js)
  if (subPath === "/admin/backups" && method === "GET") return jsonResp({ ok: true, backups: await listBackups(env) }, 200);
  if (subPath === "/admin/backups" && method === "POST") {
    await makeBackup(env, "now-" + Date.now(), accountsFor(env));
    return jsonResp({ ok: true, backups: await listBackups(env) }, 200);
  }
  if (subPath === "/admin/backups/restore" && method === "POST") {
    const parts = (Array.isArray(body && body.parts) ? body.parts : []).filter((p) => Object.prototype.hasOwnProperty.call(PARTS, p));
    if (!parts.length) return jsonResp({ ok: false, error: "Choose what to put back" }, 400);
    const done = await restoreBackup(env, String((body && body.name) || ""), parts, accountsFor(env));
    return done ? jsonResp(Object.assign({ ok: true }, done), 200) : jsonResp({ ok: false, error: "This copy can't be read" }, 404);
  }

  // GET /api/admin/bot-stats
  if (subPath === "/admin/candidates" && method === "GET") {
    return jsonResp(await candidatesOverview(env), 200);
  }

  if (subPath === "/admin/bot-stats" && method === "GET") {
    return jsonResp(await computeBotStats(db), 200);
  }

  // --- Payment reminder: toggle + lead time + editable text ---
  if (subPath === "/admin/payment-reminder" && method === "GET") {
    const settings = (await db.get("Settings", "json")) || {};
    const cfg = getPaymentReminderSettings(settings);
    const botTexts = await loadBotTexts(db);
    let last = null;
    try { last = settings.payment_reminder_last ? JSON.parse(settings.payment_reminder_last) : null; } catch (e) {}
    return jsonResp({
      ok: true,
      enabled: cfg.enabled,
      hoursBefore: cfg.hoursBefore,
      text: cfg.text || botTexts.bot_text_payment_reminder,
      defaultText: botTexts.bot_text_payment_reminder,
      firedFor: settings.payment_reminder_fired || "",
      last: last,
      testDate: settings.test_date || "",
    }, 200);
  }

  if (subPath === "/admin/payment-reminder" && method === "POST") {
    const settings = (await db.get("Settings", "json")) || {};
    const current = getPaymentReminderSettings(settings);
    const payload = body || {};
    const next = {
      enabled: payload.enabled === undefined ? current.enabled : payload.enabled === true,
      hoursBefore:
        payload.hoursBefore === undefined || payload.hoursBefore === ""
          ? current.hoursBefore
          : Math.max(1, Math.min(720, Number(payload.hoursBefore) || current.hoursBefore)),
      text: payload.text === undefined ? current.text : String(payload.text).slice(0, 4000),
    };
    settings.payment_reminder = JSON.stringify(next);
    await db.put("Settings", JSON.stringify(settings));
    return jsonResp({ ok: true, ...next }, 200);
  }

  // POST /api/admin/payment-reminder/test — send to the admin only
  if (subPath === "/admin/payment-reminder/test" && method === "POST") {
    if (!token) return jsonResp({ error: "Bot token not configured" }, 500);
    const settings = (await db.get("Settings", "json")) || {};
    const cfg = getPaymentReminderSettings(settings);
    const botTexts = await loadBotTexts(db);
    const regs = (await db.get("Registrations", "json")) || [];
    const sample = Array.isArray(regs) && regs.length ? regs[0] : {
      Name: "Sample Candidate",
      CandidateNumber: "000000",
      Session: "09:00",
      SpeakingTime: "10:00",
      MainTime: "09:10",
    };
    const text = renderPaymentReminderText(cfg.text || botTexts.bot_text_payment_reminder, sample, settings);
    try {
      const res = await sendTelegram(token, "sendMessage", {
        chat_id: ADMIN_TELEGRAM_ID,
        text: text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      });
      return jsonResp({ ok: !!(res && res.ok), preview: text }, 200);
    } catch (e) {
      return jsonResp({ ok: false, error: e.message }, 500);
    }
  }

  // POST /api/admin/payment-reminder/send — send now to every linked candidate
  if (subPath === "/admin/payment-reminder/send" && method === "POST") {
    if (!token) return jsonResp({ error: "Bot token not configured" }, 500);
    const settings = (await db.get("Settings", "json")) || {};
    const result = await sendPaymentReminders(db, token, settings);
    settings.payment_reminder_last = JSON.stringify({ at: new Date().toISOString(), ...result });
    await db.put("Settings", JSON.stringify(settings));
    return jsonResp({ ok: true, ...result }, 200);
  }

  // --- Broadcast preview recipients: chosen candidates also get previews ---
  if (subPath === "/admin/broadcast-preview-recipients" && method === "GET") {
    const settings = (await db.get("Settings", "json")) || {};
    return jsonResp({ ok: true, recipients: parsePreviewRecipients(settings) }, 200);
  }

  if (subPath === "/admin/broadcast-preview-recipients" && method === "POST") {
    const settings = (await db.get("Settings", "json")) || {};
    const list = Array.isArray(body && body.recipients) ? body.recipients : [];
    const clean = list
      .map((v) => String(v).replace(/\D/g, ""))
      .filter((v, i, arr) => v.length > 0 && v.length <= 8 && arr.indexOf(v) === i)
      .slice(0, 100);
    settings.broadcast_preview_recipients = JSON.stringify(clean);
    await db.put("Settings", JSON.stringify(settings));
    return jsonResp({ ok: true, recipients: clean }, 200);
  }

  // GET /api/admin/broadcast-preview-count?audience=...
  if (subPath === "/admin/broadcast-preview-count" && method === "GET") {
    let audience;
    try {
      audience = qsParams.audience ? JSON.parse(qsParams.audience) : "all_linked";
    } catch (e) {
      audience = "all_linked";
    }
    const recipients = await resolveAudience(audience, db);
    return jsonResp({ count: recipients.length }, 200);
  }

  // POST /api/admin/broadcast — create + start
  if (subPath === "/admin/broadcast" && method === "POST") {
    if (!body || !body.text) return jsonResp({ error: "text required" }, 400);
    const text = String(body.text).slice(0, 4000); // Telegram message limit
    const audience = body.audience || "all_linked";
    const recipients = await resolveAudience(audience, db);
    const id = "b" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const record = {
      id,
      createdAt: new Date().toISOString(),
      status: recipients.length === 0 ? "done" : "queued",
      text,
      audience,
      recipients,
      cursor: 0,
      sent: [],
      failed: [],
      startedAt: null,
      finishedAt: recipients.length === 0 ? new Date().toISOString() : null,
    };
    await db.put("broadcast:" + id, JSON.stringify(record));
    await appendBroadcastIndex(db, id);
    if (recipients.length > 0) {
      ctx.waitUntil(processBroadcast(id, env));
    }
    return jsonResp({ id, recipients: recipients.length }, 201);
  }

  // POST /api/admin/broadcast/preview — DM the admin plus any chosen preview
  // recipients (Settings.broadcast_preview_recipients = [candidate numbers]).
  if (subPath === "/admin/broadcast/preview" && method === "POST") {
    if (!body || !body.text) return jsonResp({ error: "text required" }, 400);
    if (!token) return jsonResp({ error: "Bot token not configured" }, 500);
    const text = String(body.text).slice(0, 4000);
    const settings = (await db.get("Settings", "json")) || {};
    const previewRows = parsePreviewRecipients(settings);
    const regs = (await db.get("Registrations", "json")) || [];
    const users = (await db.get("TelegramUsers", "json")) || {};
    const targets = [];
    targets.push(...adminIdsOf(settings));
    if (Array.isArray(regs)) {
      for (const r of regs) {
        const cn = String(r.CandidateNumber || r.candidatenumber || "").trim();
        if (!cn || previewRows.indexOf(cn) === -1) continue;
        regChats(users, r).forEach((cid) => {
          if (targets.indexOf(cid) === -1) targets.push(cid);
        });
      }
    }
    let okCount = 0;
    const errors = [];
    for (const chatId of targets) {
      try {
        const res = await sendTelegram(token, "sendMessage", {
          chat_id: chatId,
          text,
          parse_mode: "HTML",
          disable_web_page_preview: true,
        });
        if (res && res.ok) okCount++;
        else errors.push((res && res.description) || "unknown");
      } catch (e) {
        errors.push(e.message);
      }
    }
    return jsonResp({ ok: okCount > 0, sent: okCount, recipients: targets.length, errors }, 200);
  }

  // GET /api/admin/broadcast/:id
  const getMatch = subPath.match(/^\/admin\/broadcast\/([A-Za-z0-9]+)$/);
  if (getMatch && method === "GET") {
    const rec = await db.get("broadcast:" + getMatch[1], "json");
    if (!rec) return jsonResp({ error: "Not found" }, 404);
    return jsonResp(rec, 200);
  }

  // POST /api/admin/broadcast/:id/retry-failed
  const retryMatch = subPath.match(/^\/admin\/broadcast\/([A-Za-z0-9]+)\/retry-failed$/);
  if (retryMatch && method === "POST") {
    const recId = retryMatch[1];
    const rec = await db.get("broadcast:" + recId, "json");
    if (!rec) return jsonResp({ error: "Not found" }, 404);
    if (!rec.failed || rec.failed.length === 0) {
      return jsonResp({ error: "No failed recipients to retry" }, 400);
    }
    const failedIds = rec.failed.map((f) => f.chatId);
    rec.recipients = rec.recipients.concat(failedIds);
    rec.failed = [];
    rec.status = "queued";
    rec.finishedAt = null;
    await db.put("broadcast:" + recId, JSON.stringify(rec));
    ctx.waitUntil(processBroadcast(recId, env));
    return jsonResp({ id: recId, requeued: failedIds.length }, 200);
  }

  // GET /api/admin/broadcasts — index
  if (subPath === "/admin/broadcasts" && method === "GET") {
    const idx = (await db.get("broadcasts_index", "json")) || [];
    const out = [];
    for (const id of idx.slice(0, 10)) {
      const rec = await db.get("broadcast:" + id, "json");
      if (rec) out.push({
        id: rec.id, createdAt: rec.createdAt, status: rec.status,
        recipientCount: rec.recipients.length, sent: rec.sent.length,
        failed: rec.failed.length, text: rec.text.slice(0, 120),
      });
    }
    return jsonResp(out, 200);
  }

  return jsonResp({ error: "Unknown admin route: " + subPath }, 404);
}

function jsonResp(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

// Resolve an audience descriptor to a list of chat_ids.
// Audience: "all_linked" | { sessionLabel?, examType?, school?, status? }
// status: "pending" (seat held, not confirmed) | "confirmed" | "silent" (has not
// pressed "I will be there").
async function resolveAudience(audience, db) {
  const users = (await db.get("TelegramUsers", "json")) || {};
  if (audience === "all_linked" || !audience) {
    // (Used to return lists of chats inside the list, which Telegram refused.)
    const all = tgAllChats(users);
    for (const r of await readRegistrations(db)) regChats(users, r).forEach((c) => { if (all.indexOf(c) === -1) all.push(c); });
    return all;
  }
  // Filter audience — join Registrations on filter, map to chat ids by phone.
  let regs = (await db.get("Registrations", "json")) || [];
  if (!Array.isArray(regs)) regs = [];
  const f = audience;
  const matchSession = f.sessionLabel
    ? (r) => String(r.Session || "").replace(/ \(est\.\)$/, "").trim() === f.sessionLabel
    : null;
  const matchExam = f.examType
    ? (r) => String(r.ExamType || r.examtype || "").toLowerCase() === String(f.examType).toLowerCase()
    : null;
  const matchSchool = f.school
    ? (r) => String(r.School || r.school || "") === f.school
    : null;
  const out = [];
  for (const r of regs) {
    if (matchSession && !matchSession(r)) continue;
    if (matchExam && !matchExam(r)) continue;
    if (matchSchool && !matchSchool(r)) continue;
    if (f.status === "pending" && r.Confirmed === true) continue;
    if (f.status === "confirmed" && r.Confirmed !== true) continue;
    if (f.status === "silent" && r.Attending === "yes") continue;
    regChats(users, r).forEach((cid) => {
      if (out.indexOf(cid) === -1) out.push(cid);
    });
  }
  return out;
}

async function appendBroadcastIndex(db, id) {
  let idx = (await db.get("broadcasts_index", "json")) || [];
  if (!Array.isArray(idx)) idx = [];
  idx.unshift(id);
  idx = idx.slice(0, 50); // keep last 50 ids (UI shows top 10)
  await db.put("broadcasts_index", JSON.stringify(idx));
}

// Pull the broadcast record from KV and send to recipients in chunks,
// updating the cursor in KV after each chunk so a Worker timeout doesn't
// lose progress. handleScheduled resumes any record left in "running" state.
async function processBroadcast(id, env) {
  const db = env.MOCK_DB;
  const token = env.BOT_TOKEN;
  if (!db || !token) return;

  let rec = await db.get("broadcast:" + id, "json");
  if (!rec || rec.status === "done") return;
  if (!rec.startedAt) rec.startedAt = new Date().toISOString();
  rec.status = "running";
  await db.put("broadcast:" + id, JSON.stringify(rec));

  const CHUNK = 5; // 5 concurrent → ~25 msgs/sec with the 200ms pacing below
  const PACING_MS = 200; // gap between chunks → 25 msgs/sec ceiling
  // Stop processing if we've been at it too long; the next cron tick will resume.
  const SOFT_DEADLINE_MS = 25_000;
  const startTime = Date.now();

  try {
    while (rec.cursor < rec.recipients.length) {
      if (Date.now() - startTime > SOFT_DEADLINE_MS) {
        // Leave status as "running" — the scheduled handler will pick it up.
        await db.put("broadcast:" + id, JSON.stringify(rec));
        return;
      }
      const chunk = rec.recipients.slice(rec.cursor, rec.cursor + CHUNK);
      const results = await Promise.all(
        chunk.map((chatId) =>
          sendTelegram(token, "sendMessage", {
            chat_id: chatId,
            text: rec.text,
            parse_mode: "HTML",
            disable_web_page_preview: true,
          })
            .then((res) => ({ chatId, ok: !!(res && res.ok), res }))
            .catch((e) => ({ chatId, ok: false, error: e.message }))
        )
      );
      for (const r of results) {
        if (r.ok) rec.sent.push(r.chatId);
        else
          rec.failed.push({
            chatId: r.chatId,
            error: r.error || (r.res && r.res.description) || "unknown",
            at: new Date().toISOString(),
          });
      }
      rec.cursor += chunk.length;
      await db.put("broadcast:" + id, JSON.stringify(rec));
      // Pace to stay under Telegram's 30 msgs/sec global limit.
      if (rec.cursor < rec.recipients.length) {
        await new Promise((r) => setTimeout(r, PACING_MS));
      }
    }
    rec.status = "done";
    rec.finishedAt = new Date().toISOString();
    await db.put("broadcast:" + id, JSON.stringify(rec));

    // Summary DM to admin.
    try {
      await tellAdmins(env,
        "📣 <b>Broadcast complete</b>\n" +
        "Sent: <b>" + rec.sent.length + "</b>\n" +
        "Failed: <b>" + rec.failed.length + "</b>\n" +
        "Recipients: <b>" + rec.recipients.length + "</b>");
      if (rec.sent.length) await sendCopy(db, token, "Broadcast", rec.text, { name: rec.sent.length + (rec.sent.length === 1 ? " person" : " people") }, { skip: rec.sent });
    } catch (e) {}
  } catch (err) {
    // Leave the record in "running" so the cron can resume it.
    try {
      rec.lastError = String(err && err.message || err);
      await db.put("broadcast:" + id, JSON.stringify(rec));
    } catch (e) {}
  }
}

// Compute stats for the admin Stats sub-tab.
async function computeBotStats(db) {
  const regs = (await db.get("Registrations", "json")) || [];
  const users = (await db.get("TelegramUsers", "json")) || {};
  const settings = (await db.get("Settings", "json")) || {};
  let linked = 0;
  for (const r of Array.isArray(regs) ? regs : []) {
    if (regChats(users, r).length) linked++;
  }
  const totalRegs = Array.isArray(regs) ? regs.length : 0;
  const idx = (await db.get("broadcasts_index", "json")) || [];
  let lastBroadcast = null;
  if (idx.length) {
    const rec = await db.get("broadcast:" + idx[0], "json");
    if (rec) {
      lastBroadcast = {
        id: rec.id,
        createdAt: rec.createdAt,
        status: rec.status,
        sent: rec.sent.length,
        failed: rec.failed.length,
        recipients: rec.recipients.length,
      };
    }
  }
  // Next scheduled send
  let nextScheduledSend = null;
  if (settings.test_date) {
    let schedules = [];
    try {
      schedules = settings.bot_schedules ? JSON.parse(settings.bot_schedules) : [];
    } catch (e) {}
    if (!Array.isArray(schedules) || !schedules.length) {
      schedules = [{ id: "default", label: "Day-before reminder", hoursBeforeTest: 9, templateKey: "reminder", active: true }];
    }
    const testMs = new Date(settings.test_date).getTime();
    const now = Date.now();
    for (const s of schedules) {
      if (!s.active) continue;
      const fireMs = testMs - Number(s.hoursBeforeTest || 0) * 3600_000;
      if (fireMs > now && (!nextScheduledSend || fireMs < nextScheduledSend.fireMs)) {
        nextScheduledSend = { fireMs, label: s.label, hoursBeforeTest: s.hoursBeforeTest };
      }
    }
    if (nextScheduledSend) nextScheduledSend.fireAt = new Date(nextScheduledSend.fireMs).toISOString();
  }
  return {
    linkedCount: linked,
    unlinkedCount: Math.max(0, totalRegs - linked),
    totalRegistrations: totalRegs,
    lastBroadcast,
    nextScheduledSend,
    lastCronError: settings.cron_last_error || null,
    reminderSent: settings.reminder_sent || null,
  };
}

function generateUniqueCandidateNumber(existingRows, reserved) {
  var existingSet = new Set(reserved && typeof reserved === "object" ? Object.keys(reserved) : []);
  for (var i = 0; i < existingRows.length; i++) {
    var val = existingRows[i].CandidateNumber || existingRows[i].candidatenumber;
    if (val) existingSet.add(String(val));
  }
  var attempts = 0;
  var base = Math.pow(10, CANDIDATE_NUMBER_LENGTH - 1);
  var span = 9 * base;
  while (attempts < 1000) {
    var candidateNumber = String(Math.floor(base + Math.random() * span));
    if (!existingSet.has(candidateNumber)) {
      return candidateNumber;
    }
    attempts++;
  }
  return String(Math.floor(base + Math.random() * span));
}

function backfillCandidateNumbers(rows, reserved) {
  var changed = false;
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (!r.CandidateNumber && !r.candidatenumber) {
      r.CandidateNumber = generateUniqueCandidateNumber(rows, reserved);
      changed = true;
    }
  }
  return changed;
}

function parseTimeToMin(timeStr) {
  if (!timeStr) return NaN;
  var clean = String(timeStr).replace(/ \(est\.\)$/, "").trim();
  var p = clean.split(":");
  if (p.length < 2) return NaN;
  return parseInt(p[0], 10) * 60 + parseInt(p[1], 10);
}

// Validate the chosen Session + SpeakingTime against session_config and the
// existing Registrations roster. Returns an error code on conflict, or null when fine.
// Authoritative checks: structural overlap with the student's own main, and
// over-capacity speaking-slot bookings (counted against Registrations, since
// the client decrements Seats BEFORE this POST runs).

// --- Speaking-slot capacity: ONE rule for grid, POST and slot changes ---
// A slot is offered with capacity = teachers of the first speaking-enabled
// session (the same number the client grid prints). Every path must use these
// helpers, otherwise the client offers 1 seat while the server accepts 2.
function normalizeTimeLabel(v) {
  const s = String(v == null ? "" : v).replace(/ \(est\.\)$/i, "").trim();
  const m = s.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return "";
  const h = parseInt(m[1], 10);
  const mi = parseInt(m[2], 10);
  if (isNaN(h) || isNaN(mi) || h > 23 || mi > 59) return "";
  return (h < 10 ? "0" + h : String(h)) + ":" + (mi < 10 ? "0" + mi : String(mi));
}

function speakingSlotTeachers(sessions) {
  if (!Array.isArray(sessions)) return 0;
  for (const s of sessions) {
    if (!s || s.speakingEnabled === false) continue;
    const n = Number(s.teachers) || 0;
    if (n > 0) return n;
  }
  return 0;
}

function speakKeyLabel(key) {
  const m = String(key || "").match(/^speak_(\d{1,2})(\d{2})$/);
  return m ? normalizeTimeLabel(m[1] + ":" + m[2]) : "";
}

function countSpeakingHolders(registrations, slotLabel, excludeCn) {
  const target = normalizeTimeLabel(slotLabel);
  if (!target) return 0;
  let held = 0;
  for (const r of registrations || []) {
    if (r.NoSeat === "session") continue; // their session is gone, so is the talk
    const rs = normalizeTimeLabel(r.SpeakingTime || r.speakingtime);
    if (rs !== target) continue;
    if (excludeCn && String(r.CandidateNumber || r.candidatenumber || "").trim() === excludeCn) continue;
    held++;
  }
  return held;
}

async function validateScheduling(db, registrations, payload) {
  if (!payload) return null;
  const settings = (await db.get("Settings", "json")) || {};
  // Regular mode has no sessions and no seat caps — nothing to validate beyond
  // the deadline gate (handled client-side + by the duplicate-phone check).
  const mode = String(settings.registration_mode || "").trim();
  if (mode === "regular") return null;
  const cfgRaw = settings.session_config;
  if (!cfgRaw) return null; // No config saved yet → nothing to validate against
  let sessions;
  try {
    sessions = typeof cfgRaw === "string" ? JSON.parse(cfgRaw) : cfgRaw;
  } catch (e) {
    return null;
  }
  if (!Array.isArray(sessions) || !sessions.length) return null;

  const sessionLabel = String(payload.Session || "").replace(/ \(est\.\)$/, "").trim();
  if (!sessionLabel) return null;
  const sess = sessions.find((s) => String(s.label).trim() === sessionLabel);
  if (!sess) return "SESSION_NOT_FOUND";

  // Main Session Capacity Check: count existing registrations holding this exact main session
  const maxMainSeats = Number(sess.mainSeats) || Number(sess.maxSeats) || 10;
  let mainHeld = 0;
  if (Array.isArray(registrations)) {
    for (const r of registrations) {
      const ms = String(r.Session || r.session || "").replace(/ \(est\.\)$/, "").trim();
      if (ms === sessionLabel) mainHeld++;
    }
  }
  if (mainHeld >= maxMainSeats) return "SESSION_FULL";

  const speakRaw = payload.SpeakingTime;
  if (!speakRaw) return null; // L+R only — session check done!
  const speakLabel = normalizeTimeLabel(speakRaw);
  if (!speakLabel) return null;

  const toMin = (s) => {
    const p = String(s).split(":");
    return parseInt(p[0], 10) * 60 + parseInt(p[1], 10);
  };
  const dur = Number(sess.speakingDuration) || 15;
  const mDur = Number(sess.mainDuration) || 150;
  const buf = sess.bufferMinutes !== undefined ? Number(sess.bufferMinutes) : 10;
  const mStart = toMin(sess.label) - buf;
  const mEnd = toMin(sess.label) + mDur + buf;
  const sStart = toMin(speakLabel);
  const sEnd = sStart + dur;

  // Overlap with the student's OWN main session (with buffer) is forbidden.
  if (sStart < mEnd && sEnd > mStart) return "SPEAKING_OVERLAPS_MAIN";

  // Capacity check: one shared rule with the client grid (speakingSlotTeachers),
  // so the number of seats shown and the number accepted can never disagree.
  const teachers = speakingSlotTeachers(sessions);
  if (teachers <= 0) return "SPEAKING_DISABLED";
  const held = countSpeakingHolders(registrations, speakLabel);
  if (held >= teachers) return "SPEAKING_SLOT_FULL";
  // A page opened before the admin changed the hours may still offer a time that is gone.
  const mine = parseSessions(settings).find((s) => s.label === sessionLabel);
  if (mine && !(speakingGrid(parseSessions(settings), settings)[mine.id] || []).includes(speakLabel)) return "SPEAKING_SLOT_FULL";

  return null;
}

// Best-effort convergence after a write: KV has no compare-and-set, so two
// simultaneous booking requests can both pass validation and land on the same
// seat. Re-read, and if the slot is over capacity, keep the earliest bookings
// (Timestamp, then CandidateNumber) and drop the row that arrived last.
async function releaseOverbookedSlot(db, cn) {
  const rows = (await db.get("Registrations", "json")) || [];
  if (!Array.isArray(rows)) return false;
  const settings = (await db.get("Settings", "json")) || {};
  let sessions = [];
  try {
    sessions = typeof settings.session_config === "string" ? JSON.parse(settings.session_config) : settings.session_config;
  } catch (e) {}
  const cap = speakingSlotTeachers(sessions);
  if (cap <= 0) return false;

  const mine = rows.find((r) => String(r.CandidateNumber || r.candidatenumber || "").trim() === String(cn));
  if (!mine) return false;
  const label = normalizeTimeLabel(mine.SpeakingTime || mine.speakingtime);
  if (!label) return false;

  const holders = rows.filter((r) => normalizeTimeLabel(r.SpeakingTime || r.speakingtime) === label);
  if (holders.length <= cap) return false;
  holders.sort((a, b) => {
    const ta = String(a.Timestamp || ""), tb = String(b.Timestamp || "");
    if (ta !== tb) return ta < tb ? -1 : 1;
    return String(a.CandidateNumber || "") < String(b.CandidateNumber || "") ? -1 : 1;
  });
  const winner = holders.slice(0, cap).some((r) => String(r.CandidateNumber || "").trim() === String(cn));
  if (winner) return false;
  const kept = rows.filter((r) => String(r.CandidateNumber || r.candidatenumber || "").trim() !== String(cn));
  // The sheet follows through the KV mirror. (This used to call bgSync(), which
  // does not exist in this scope: the ReferenceError was swallowed by the
  // caller, so the losing candidate was removed but still told "registered".)
  await db.put("Registrations", JSON.stringify(kept));
  return true;
}

function withoutLinkToken(reg) {
  if (!reg || typeof reg !== "object") return reg;
  const copy = Object.assign({}, reg);
  delete copy.LinkToken;
  delete copy.TgChats;
  delete copy.Fresh;
  delete copy.Before;
  return copy;
}

function correctRegistration(reg) {
  if (!reg) return reg;
  // The previous body shifted Speaking/Main times by +10 minutes when they
  // matched the old queue-derived pattern (session + 150 + n*15). That logic
  // pre-dates the explicit-slot grid and now actively CORRUPTS new-model
  // registrations on every POST and every read: a student picking speak=10:45
  // for main 08:00 gets silently rewritten to 10:55 in Sheets, etc.
  //
  // Times now come from the client as the student's chosen explicit values
  // and must not be modified server-side. Keep this as an identity function
  // so the 9 call sites in this file don't need to change.
  return reg;
}

async function clearGasSheet(env, sheetName) {
  const r = await gasCall(env, {
    method: "DELETE",
    sheet: sheetName,
    path: GAS_ROUTE_CLEAR,
    query: { sheet: sheetName },
    body: null,
  });
  if (!r.ok) console.error("Failed to clear Google Sheet: " + sheetName, r.error);
}

// ------------------------------------------------------------
// TEST-CYCLE CLEANUP
// Shared by the hourly cron (N days after the test) and by the Settings save
// (admin sets a new test date after the old test day is over). Registrations,
// seats and the current Telegram links are cleared; the Registrations sheet
// empties itself through the KV mirror. Kept for later: candidate number ->
// phone/name (results lookups and unique numbers) and phone -> Telegram chats
// (results can still be delivered). Results are never touched.
// ------------------------------------------------------------
function testAnchor(settings) {
  return String((settings && (settings.test_date || settings.regular_arrival_at)) || "").trim();
}

// True once the whole test day (Tashkent time) is over, not merely the start time.
function testDayIsOver(anchorStr, nowMs) {
  const t = Date.parse(anchorStr);
  if (!Number.isFinite(t)) return false;
  const local = new Date(t + UZT_OFFSET_MS);
  const nextMidnightLocal = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + 1);
  return (nowMs || Date.now()) >= nextMidnightLocal - UZT_OFFSET_MS;
}

async function cleanupTestCycle(env, anchorStr) {
  const db = env.MOCK_DB;
  let regs = (await db.get("Registrations", "json")) || [];
  if (!Array.isArray(regs)) regs = [];

  const ledger = (await db.get("CandidateLedger", "json")) || {};
  for (const r of regs) {
    const cn = String((r && (r.CandidateNumber || r.candidatenumber)) || "").trim();
    if (!cn) continue;
    ledger[cn] = {
      p: normPhone9(r.Phone || r.phone),
      n: String(r.Name || r.name || "").slice(0, 120),
      d: anchorStr,
    };
  }
  await db.put("CandidateLedger", JSON.stringify(ledger));

  const users = (await db.get("TelegramUsers", "json")) || {};
  const directory = mergeTgMaps((await db.get("TelegramDirectory", "json")) || {}, users);
  await db.put("TelegramDirectory", JSON.stringify(directory));

  await db.put("Registrations", JSON.stringify([]));
  await db.put("TelegramUsers", JSON.stringify({}));
  await db.put("Seats", JSON.stringify({}));
  return regs.length;
}

// ============================================================
// CRON SCHEDULED HANDLER — runs hourly
// ============================================================
// Drives three things:
// 1) Auto-cleanup of registrations N days after the test date.
// 2) Multi-entry reminder scheduling (`bot_schedules`) — fires each
//    entry exactly once when (test_date - hoursBeforeTest) falls in
//    the past hour.
// 3) Resumes any in-flight broadcasts whose Worker invocation died.
// ----------------------------------------------------------
// PAYMENT REMINDER — automatic, admin-toggleable, editable text.
// Settings.payment_reminder = { enabled, hoursBefore, text? }
// Text lives in bot_text_payment_reminder (editable in the admin Texts tab);
// the admin may also override it inline from the Reminders tab.
// ----------------------------------------------------------
const DEFAULT_PAYMENT_REMINDER = { enabled: false, hoursBefore: 48 };

function getPaymentReminderSettings(settings) {
  var raw = settings && settings.payment_reminder;
  var obj = raw;
  if (typeof raw === "string") {
    try { obj = JSON.parse(raw); } catch (e) { obj = null; }
  }
  obj = obj && typeof obj === "object" ? obj : {};
  var hours = Number(obj.hoursBefore);
  return {
    enabled: obj.enabled === true,
    hoursBefore: isFinite(hours) && hours > 0 ? hours : DEFAULT_PAYMENT_REMINDER.hoursBefore,
    text: typeof obj.text === "string" ? obj.text : "",
  };
}

function parsePreviewRecipients(settings) {
  var raw = settings && settings.broadcast_preview_recipients;
  var list = raw;
  if (typeof raw === "string") {
    try { list = JSON.parse(raw); } catch (e) { list = []; }
  }
  if (!Array.isArray(list)) return [];
  return list.map((v) => String(v).replace(/\D/g, "")).filter((v) => v.length > 0);
}

function renderPaymentReminderText(template, reg, settings) {
  var speak = String(reg.SpeakingTime || reg.speakingtime || "—").replace(/ \(est\.\)$/, "");
  var main = String(reg.MainTime || reg.maintime || "").replace(/ \(est\.\)$/, "");
  var date = testDateLabel(settings);
  // A candidate without a speaking test gets no empty "Speaking: —" line.
  var lines = String(template || "").split("\n");
  if (!normalizeTimeLabel(speak)) lines = lines.filter(function (l) { return l.indexOf("{speak_time}") === -1; });
  if (!main) lines = lines.filter(function (l) { return l.indexOf("{main_time}") === -1; });
  return lines.join("\n")
    .replace(/\{name\}/g, escHtml(reg.Name || reg.name || "Candidate"))
    .replace(/\{cn\}/g, escHtml(reg.CandidateNumber || reg.candidatenumber || ""))
    .replace(/\{test_date\}/g, escHtml(date))
    .replace(/\{session\}/g, escHtml(String(reg.Session || "").replace(/ \(est\.\)$/, "")))
    .replace(/\{main_time\}/g, escHtml(main))
    .replace(/\{speak_time\}/g, escHtml(speak));
}

async function sendPaymentReminders(db, token, settings) {
  var cfg = getPaymentReminderSettings(settings);
  var botTexts = await loadBotTexts(db);
  var template = cfg.text || botTexts.bot_text_payment_reminder;
  var regs = (await db.get("Registrations", "json")) || [];
  if (!Array.isArray(regs)) regs = [];
  var users = (await db.get("TelegramUsers", "json")) || {};

  var sent = 0, failed = 0, unlinked = 0, copies = sentCopies(db, token);
  var seen = {};
  for (const reg of regs) {
    if (reg.Confirmed !== true || reg.NoSeat === "session") continue; // a held seat is not a registration yet, a removed one not any more
    var cids = regChats(users, reg);
    if (!cids.length) { unlinked++; continue; }
    var msg = renderPaymentReminderText(template, reg, settings), got = false;
    for (const cid of cids) {
      var key = cid + ":" + (reg.CandidateNumber || "");
      if (seen[key]) continue;
      seen[key] = 1;
      try {
        var res = await sendTelegram(token, "sendMessage", {
          chat_id: cid,
          text: msg,
          parse_mode: "HTML",
          disable_web_page_preview: true,
        });
        if (res && res.ok) { sent++; got = true; } else failed++;
      } catch (e) { failed++; }
    }
    if (got) copies.add("Payment reminder", msg, reg);
  }
  await copies.send();
  return { sent: sent, failed: failed, unlinked: unlinked };
}

// Fires once per test date when the reminder window is reached.
async function maybeSendPaymentReminder(env) {
  var db = env.MOCK_DB, token = env.BOT_TOKEN;
  if (!db || !token) return;
  var settings = (await db.get("Settings", "json")) || {};
  var cfg = getPaymentReminderSettings(settings);
  if (!cfg.enabled || !settings.test_date) return;
  var testAt = new Date(settings.test_date).getTime();
  if (!isFinite(testAt)) return;
  var fireAt = testAt - cfg.hoursBefore * 3600 * 1000;
  var now = Date.now();
  if (now < fireAt) return;
  // one hour late is still useful; beyond that (e.g. after the test) skip.
  if (now > testAt) return;
  var fired = settings.payment_reminder_fired || "";
  if (fired === settings.test_date) return;

  var result = await sendPaymentReminders(db, token, settings);
  settings.payment_reminder_fired = settings.test_date;
  settings.payment_reminder_last = JSON.stringify({ at: new Date().toISOString(), ...result });
  await db.put("Settings", JSON.stringify(settings));
}

// How late a scheduled reminder may still go out (missed cron tick, or a test
// date set closer than the reminder's lead time).
const REMINDER_CATCHUP_MS = 6 * 3600_000;

const accountsFor = (env) => (env.ACCOUNTS ? (b) => askAccounts(env, b) : null);
async function backupOfTheDay(env) {
  if (!env.MOCK_DB) return;
  try { await dailyBackup(env, accountsFor(env)); }
  catch (e) {
    console.error("Backup failed", String(e));
    if (!env.BOT_TOKEN || (await env.MOCK_DB.get("backup_alert"))) return;
    await env.MOCK_DB.put("backup_alert", "1", { expirationTtl: 20 * 3600 });
    for (const id of adminIdsOf(await readSettings(env.MOCK_DB))) await sendTelegram(env.BOT_TOKEN, "sendMessage", { chat_id: id, text: "The daily backup of the registrations did not work. It is tried again every hour. You can make one by hand: admin page, Backups." });
  }
}

async function handleScheduled(env, ctx) {
  var db = env.MOCK_DB;
  var token = env.BOT_TOKEN;
  if (!db || !token) return;

  try {
    var settings = (await db.get("Settings", "json")) || {};

    // --- 0) Release holds whose Telegram confirmation never came ---
    // Without this the cron's other jobs would keep counting phantom rows.
    try {
      await purgeExpiredPending(db);
    } catch (e) {
      console.error("pending purge failed", String(e && e.message || e));
    }

    // --- 3) Resume in-flight broadcasts first ---
    var idx = (await db.get("broadcasts_index", "json")) || [];
    if (Array.isArray(idx)) {
      for (var i = 0; i < idx.length; i++) {
        var rec = await db.get("broadcast:" + idx[i], "json");
        if (!rec) continue;
        if (rec.status === "running" && rec.cursor < rec.recipients.length) {
          // Resume regardless of age — Worker timed out, KV state is the truth.
          if (ctx && ctx.waitUntil) ctx.waitUntil(processBroadcast(rec.id, env));
          else await processBroadcast(rec.id, env);
        }
      }
    }

    // Payment reminder runs on its own toggle + lead time, not on the test day.
    try {
      await maybeSendPaymentReminder(env);
    } catch (pmErr) {
      console.warn("Payment reminder skipped:", pmErr);
    }
    // Re-read: the payment reminder saved its own "sent" mark, and writing the
    // copy read above would erase it (the reminder then went out again).
    settings = (await db.get("Settings", "json")) || {};

    // Times that are gone (a seat booked while the timetable was being changed) and messages
    // about them that were not sent yet.
    try {
      const mark = (await db.get("TimetableMark", "json")) || {};
      if (!(Date.now() - mark.at < 2 * 60 * 1000)) { // the settings read above may still be the old ones
        if (holdDay(settings, settings, await readRegistrations(db))) await db.put("Settings", JSON.stringify(settings));
        await applySeatMoves(env, settings, settings, !!mark.fewer);
        if (mark.fewer) await db.put("TimetableMark", JSON.stringify({ at: mark.at, fewer: false }));
      }
      await sendMoveNotices(env);
    } catch (mvErr) {
      console.error("Seats not checked", String(mvErr));
    }

    // Self-heal the Registrations sheet once an hour in case a sync was lost.
    try {
      var mirrorRows = (await db.get("Registrations", "json")) || [];
      await syncRegistrationsMirror(env, Array.isArray(mirrorRows) ? mirrorRows : []);
    } catch (mErr) {
      console.warn("Hourly sheet mirror skipped:", mErr);
    }

    // Marks typed on the site go to the Google Sheet, marks typed there come here.
    try {
      await pushMarks(env);
      await pullSheet(env, db);
    } catch (shErr) {
      console.error("Marks not compared with the sheet", String(shErr));
    }

    // Keep copies of new result documents ready for the bot.
    try {
      await warmResultDocs(env, db, 8);
    } catch (wErr) {
      console.warn("Result documents not prepared:", String(wErr));
    }

    // In Regular mode, fall back to regular_arrival_at as the anchor so admin
    // doesn't have to set two separate dates. test_date still wins when set.
    var actualTestDateStr = settings.test_date || settings.regular_arrival_at;
    if (!actualTestDateStr) return;
    var testDate = new Date(actualTestDateStr);
    if (isNaN(testDate.getTime())) return;

    var now = new Date();
    var nowUZT = new Date(now.getTime() + UZT_OFFSET_MS);
    var testDateUZT = new Date(testDate.getTime() + UZT_OFFSET_MS);

    // --- 1) AUTO-CLEANUP (adjustable delayDays after test_date) ---
    var delayDays = 2;
    if (settings.cleanup_delay_days !== undefined && settings.cleanup_delay_days !== "") {
      var parsedDays = parseInt(settings.cleanup_delay_days, 10);
      if (!isNaN(parsedDays) && parsedDays >= 0) {
        delayDays = parsedDays;
      }
    }
    var clearDate = new Date(testDate.getTime() + delayDays * 24 * 60 * 60 * 1000);
    var clearDateUZT = new Date(clearDate.getTime() + UZT_OFFSET_MS);
    var isClearDayOrAfter =
      (nowUZT.getUTCFullYear() > clearDateUZT.getUTCFullYear()) ||
      (nowUZT.getUTCFullYear() === clearDateUZT.getUTCFullYear() && nowUZT.getUTCMonth() > clearDateUZT.getUTCMonth()) ||
      (nowUZT.getUTCFullYear() === clearDateUZT.getUTCFullYear() && nowUZT.getUTCMonth() === clearDateUZT.getUTCMonth() && nowUZT.getUTCDate() >= clearDateUZT.getUTCDate());

    if (isClearDayOrAfter && settings.cleaned_up !== actualTestDateStr) {
      var clearedCount = await cleanupTestCycle(env, actualTestDateStr);
      var freshS = (await db.get("Settings", "json")) || {};
      freshS.cleaned_up = actualTestDateStr;
      freshS.bot_schedule_fired = "{}"; // reset so next test_date can fire schedules
      await db.put("Settings", JSON.stringify(freshS));

      try {
        await sendTelegram(token, "sendMessage", {
          chat_id: ADMIN_TELEGRAM_ID,
          text: "🧹 <b>Database & Sheets Auto-Cleaned</b>\n\nThe test day has passed. " + clearedCount + " registration(s) and the Registrations sheet were cleared for your next test. Candidates can still get their results from the bot.",
          parse_mode: "HTML"
        });
      } catch (e) {}
      return;
    }

    // --- 2) Schedule list ---
    var schedules;
    try {
      schedules = settings.bot_schedules ? JSON.parse(settings.bot_schedules) : null;
    } catch (e) { schedules = null; }
    if (!Array.isArray(schedules) || !schedules.length) {
      // Default: today's behavior — one entry, fires 9h before test_date.
      schedules = [{
        id: "default", label: "Day-before reminder",
        hoursBeforeTest: 9, templateKey: "reminder", active: true,
      }];
    }

    // Idempotence ledger: { [test_date]: { [entryId]: true } }
    var firedLedger;
    try {
      firedLedger = settings.bot_schedule_fired ? JSON.parse(settings.bot_schedule_fired) : {};
    } catch (e) { firedLedger = {}; }
    if (!firedLedger[actualTestDateStr]) firedLedger[actualTestDateStr] = {};

    var fired = false;
    for (var s = 0; s < schedules.length; s++) {
      var entry = schedules[s];
      if (!entry.active) continue;
      if (firedLedger[actualTestDateStr][entry.id]) continue;
      var fireMs = testDate.getTime() - Number(entry.hoursBeforeTest || 0) * 3600_000;
      // Fire once the time is reached. A late run (a cron tick that failed, or
      // a test date set less than hoursBeforeTest away) still sends, up to
      // REMINDER_CATCHUP_MS late and never after the test has started.
      var dt = now.getTime() - fireMs;
      if (dt < 0 || dt >= REMINDER_CATCHUP_MS) continue;
      if (now.getTime() >= testDate.getTime()) continue;

      var result = await sendAllReminders(db, token);
      firedLedger[actualTestDateStr][entry.id] = true;
      // Write onto a fresh copy so admin edits made while sending are kept.
      var freshSettings = (await db.get("Settings", "json")) || {};
      freshSettings.bot_schedule_fired = JSON.stringify(firedLedger);
      freshSettings.reminder_sent = nowUZT.toISOString().slice(0, 10); // legacy field — keep for /stats
      await db.put("Settings", JSON.stringify(freshSettings));
      settings = freshSettings;
      fired = true;

      try {
        await tellAdmins(env, "⏰ " + escHtml(entry.label || entry.id) + "\n" + reminderSummary(result));
      } catch (e) {}
    }
    if (!fired) {
      // Clear last-cron-error on a clean tick so admin Stats reflects current health.
      if (settings.cron_last_error) {
        delete settings.cron_last_error;
        await db.put("Settings", JSON.stringify(settings));
      }
    }
  } catch (cronError) {
    try {
      var settingsForErr = (await db.get("Settings", "json")) || {};
      settingsForErr.cron_last_error = String(cronError && cronError.message || cronError);
      await db.put("Settings", JSON.stringify(settingsForErr));
    } catch (e) {}
    try {
      await sendTelegram(token, "sendMessage", {
        chat_id: ADMIN_TELEGRAM_ID,
        text: "🚨 <b>CRON Reminder Task Failure Alert</b>\n\nAn unexpected error occurred during the hourly cron execution:\n\n<code>" + escHtml(cronError.stack || cronError.message) + "</code>",
        parse_mode: "HTML",
      });
    } catch (e) {}
  }
}

async function handleChangeSpeakingSlot(request, env, parsedBody, ctx) {
  const db = env.MOCK_DB;
  const corsHeaders = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
  };
  if (!db) {
    return new Response(JSON.stringify({ error: "Database not bound" }), {
      status: 500,
      headers: corsHeaders,
    });
  }

  const payload = parsedBody && parsedBody.data ? parsedBody.data : parsedBody;
  if (!payload || !payload.NewSpeakingTime) {
    return new Response(
      JSON.stringify({ error: "NewSpeakingTime is required." }),
      { status: 400, headers: corsHeaders }
    );
  }

  const cn = String(payload.CandidateNumber || "").trim();
  const phone = String(payload.Phone || "").replace(/\D/g, "").slice(-9);
  const newTime = normalizeTimeLabel(payload.NewSpeakingTime);

  let rows = await db.get("Registrations", "json");
  if (!Array.isArray(rows)) rows = [];

  const regIndex = rows.findIndex((r) => {
    const rCN = String(r.CandidateNumber || r.candidatenumber || "").trim();
    const rPhone = String(r.Phone || r.phone || "").replace(/\D/g, "").slice(-9);
    return !!cn && rCN === cn && !!phone && rPhone === phone;
  });

  if (regIndex === -1) {
    return new Response(
      JSON.stringify({ error: "REGISTRATION_NOT_FOUND", message: "Registration not found." }),
      { status: 404, headers: corsHeaders }
    );
  }

  const reg = rows[regIndex];
  const oldTime = normalizeTimeLabel(reg.SpeakingTime || reg.speakingtime);

  if (oldTime === newTime) {
    return new Response(
      JSON.stringify({ ok: true, speakingTime: newTime }),
      { status: 200, headers: corsHeaders }
    );
  }

  // Authoritative capacity validation on current live KV roster.
  // Same rule as the grid and the registration POST (speakingSlotTeachers).
  const settings = (await db.get("Settings", "json")) || {};
  const cfgRaw = settings.session_config;
  let sessions = [];
  try {
    sessions = typeof cfgRaw === "string" ? JSON.parse(cfgRaw) : (cfgRaw || []);
  } catch (e) {}
  const capacity = speakingSlotTeachers(sessions) || 1;
  const held = countSpeakingHolders(rows, newTime, String(reg.CandidateNumber || reg.candidatenumber || "").trim());
  const taken = () => new Response(
    JSON.stringify({ error: "SPEAKING_SLOT_FULL", message: "That speaking slot was just taken by another candidate. Please choose another slot." }),
    { status: 409, headers: corsHeaders }
  );

  if (registrationClosed(settings) && !isAdminRequest(request, env)) return jsonResp({ error: "REGISTRATION_CLOSED", message: "Registration for this test is closed. Please ask the staff." }, 403);
  if (held >= capacity) return taken();
  // Its own seat always counts as free here: only the overlap with the test is new.
  const clash = await validateScheduling(db, [], { Session: reg.Session, SpeakingTime: newTime });
  if (clash === "SPEAKING_SLOT_FULL") return taken(); // not a time of this timetable
  if (clash === "SPEAKING_OVERLAPS_MAIN")
    return jsonResp({ error: "SPEAKING_OVERLAPS_MAIN", message: "That time is during your own test. Please choose another." }, 409);

  // Format speaking time to match Google Sheets standard format
  const formattedNewTime = newTime.indexOf("(est.)") !== -1 ? newTime : (newTime + " (est.)");
  rows[regIndex].SpeakingTime = formattedNewTime;
  rows[regIndex].speakingtime = formattedNewTime;
  if (rows[regIndex].NoSeat === "speaking") delete rows[regIndex].NoSeat; // they found one themselves
  if (await db.put("Registrations", JSON.stringify(rows), { guard: seatGuard(settings, rows[regIndex]) })) return taken();

  // Update Seats KV map
  let seatsObj = (await db.get("Seats", "json")) || {};
  const oldPoolId = "speak_" + oldTime.replace(":", "");
  const newPoolId = "speak_" + newTime.replace(":", "");

  if (oldTime && seatsObj[oldPoolId] !== undefined) {
    seatsObj[oldPoolId] = Number(seatsObj[oldPoolId]) + 1; // restore old slot
  }
  if (seatsObj[newPoolId] !== undefined) {
    seatsObj[newPoolId] = Math.max(0, Number(seatsObj[newPoolId]) - 1); // claim new slot
  }
  await db.put("Seats", JSON.stringify(seatsObj));

  // The Registrations sheet follows through the KV mirror.

  return new Response(
    JSON.stringify({ ok: true, speakingTime: newTime }),
    { status: 200, headers: corsHeaders }
  );
}

async function computeAuthoritativeSeats(db) {
  let settings = (await db.get("Settings", "json")) || {};
  let cfgRaw = settings.session_config;
  let sessions = [];
  if (cfgRaw) {
    try {
      sessions = typeof cfgRaw === "string" ? JSON.parse(cfgRaw) : cfgRaw;
    } catch (e) {}
  }
  let regs = (await db.get("Registrations", "json")) || [];
  if (!Array.isArray(regs)) regs = [];

  let seatsMap = {};
  const teachers = speakingSlotTeachers(sessions) || 0;

  if (Array.isArray(sessions) && sessions.length > 0) {
    sessions.forEach((s) => {
      const label = String(s.label || "").trim();
      const max = Number(s.mainSeats) || Number(s.maxSeats) || 10;
      const taken = regs.reduce((n, r) => {
        const rSess = String(r.Session || r.session || "").replace(/ \(est\.\)$/, "").trim();
        return rSess === label ? n + 1 : n;
      }, 0);
      seatsMap[s.id] = Math.max(0, max - taken);
    });
  }

  let rawKV = (await db.get("Seats", "json")) || {};
  // Every speaking key is recomputed from the roster: the stored Seats value is
  // only a cache and must never win over what is actually booked.
  Object.keys(rawKV).forEach((k) => {
    const hhmm = speakKeyLabel(k);
    if (k.startsWith("speak_") && hhmm) {
      seatsMap[k] = Math.max(0, teachers - countSpeakingHolders(regs, hhmm));
    } else if (!k.startsWith("speak_") && seatsMap[k] === undefined) {
      seatsMap[k] = rawKV[k];
    }
  });

  regs.forEach((r) => {
    const spk = normalizeTimeLabel(r.SpeakingTime || r.speakingtime);
    if (spk) {
      const poolId = "speak_" + spk.replace(":", "");
      seatsMap[poolId] = Math.max(0, teachers - countSpeakingHolders(regs, spk));
    }
  });

  return seatsMap;
}

function formatCommaScore(val) {
  if (val == null) return "-";
  let s = String(val).trim();
  if (!s || s === "N/A" || s === "Pending" || s === "Pending Evaluation" || s === "Not Included" || s === "-") return "-";
  s = s.replace(/^below\s+/i, "");
  return s.replace(".", ",");
}

// ============================================================
// TELEGRAM MINI APP (public/mini.html) — /api/tg/*
// Every call carries Telegram's signed launch data; the user id in it is the
// chat id, so the app needs no other login.
// ============================================================
const INIT_DATA_MAX_AGE_S = 24 * 3600;
const MAX_REGS_PER_CHAT = 4;

async function verifyTelegramData(raw, token) {
  if (!raw || !token || raw.length > 8192) return null;
  const params = new URLSearchParams(raw);
  const hash = params.get("hash") || "";
  const pairs = [];
  params.forEach((v, k) => { if (k !== "hash") pairs.push([k, v]); });
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const mac = toHex(await hmacSha256(await hmacSha256("WebAppData", token), pairs.map((p) => p[0] + "=" + p[1]).join("\n")));
  if (!sameText(mac, hash.toLowerCase())) return null;
  const at = Number(params.get("auth_date"));
  if (!at || Math.abs(Date.now() / 1000 - at) > INIT_DATA_MAX_AGE_S) return null;
  return params;
}

function parseSessions(settings) {
  let list = [];
  try { list = typeof settings.session_config === "string" ? JSON.parse(settings.session_config) : settings.session_config; } catch (e) {}
  return (Array.isArray(list) ? list : []).filter((s) => s && normalizeTimeLabel(s.label)).map((s) => {
    const teachers = s.teachers !== undefined ? Number(s.teachers) || 0 : s.speakingEnabled ? 1 : 0;
    return {
      id: String(s.id || s.label).replace(/^slot_/, "main_"), label: String(s.label).trim(), period: String(s.period || ""),
      seats: Number(s.mainSeats) || Number(s.maxSeats) || 10,
      dur: Number(s.mainDuration) || 150,
      buf: s.bufferMinutes !== undefined ? Number(s.bufferMinutes) || 0 : 10,
      sdur: Number(s.speakingDuration) || 15, teachers,
      speaking: s.speakingEnabled !== undefined ? !!s.speakingEnabled && teachers > 0 : teachers > 0,
    };
  });
}

// When speaking ends if the admin typed no end: everybody of the last session has had a turn.
function speakingEnd(sessions) {
  let last = 0;
  for (const s of sessions) {
    last = Math.max(last, getSessionMinutes(s.label) + s.dur);
    if (s.speaking) last = Math.max(last, getSessionMinutes(s.label) + s.dur + Math.ceil(s.seats / s.teachers) * s.sdur + s.buf + s.sdur);
  }
  return last;
}

// The same speaking grid the website draws (buildSpeakingGrid and
// normalizeDayConfig in public/app.js); returns {sessionId: ["HH:MM", …]}.
function speakingGrid(sessions, settings) {
  const ms = sessions.filter((s) => s.speaking);
  if (!ms.length) return {};
  let dc = {};
  try { dc = JSON.parse(settings.session_day_config || "{}") || {}; } catch (e) {}
  let last = speakingEnd(sessions);
  const dur = ms[0].sdur;
  const start = getSessionMinutes(dc.dayStart || "08:00");
  if (dc.keep) last = Math.max(last, getSessionMinutes(dc.keep)); // see holdDay
  let close = dc.dayCloseOverride && dc.dayClose ? getSessionMinutes(dc.dayClose) : last;
  if (close <= start) close = start + dur;
  const out = {};
  for (const s of ms) {
    const from = getSessionMinutes(s.label) - s.buf, to = getSessionMinutes(s.label) + s.dur + s.buf;
    out[s.id] = [];
    for (let t = start; t + dur <= close; t += dur) if (!(t < to && t + dur > from)) out[s.id].push(formatMinutesToHHMM(t));
  }
  return out;
}

// ============================================================
// SEATS WHOSE TIME IS GONE
// The admin may shorten the speaking hours, move a session or take one away after people have
// booked. Whoever holds a time that no longer exists gets the nearest free one of their own
// session and a message in Telegram. A session keeps its people when only its hour changes
// (same id). Nobody is moved after the test, or once their own time has begun.
// Fewer teachers: where a time now has more people than teachers, whoever registered first keeps
// it and the others move (`crowd`). With as many teachers as before, or more, nobody moves.
// Nothing free for somebody: they are told once, with an apology, and get the next free time
// with the hourly check. Until then the row says so in NoSeat ("session" or "speaking").
// ============================================================
const TIMETABLE_KEYS = ["session_config", "session_day_config", "registration_mode"];
const poolSize = (settings) => speakingSlotTeachers(parseSessions(settings).map((s) => ({ speakingEnabled: s.speaking, teachers: s.teachers })));
const sameTime = (a, b) => normalizeTimeLabel(a) === normalizeTimeLabel(b);
// The session of the new timetable a seat belongs to: by id, so a new hour keeps its people.
function sessionFinder(was, settings) {
  const before = parseSessions(was), sessions = parseSessions(settings);
  return (label) => {
    const old = before.find((s) => sameTime(s.label, label));
    return (old && sessions.find((s) => s.id === old.id)) || sessions.find((s) => sameTime(s.label, label)) || null;
  };
}

// When nobody typed an end for the day it is worked out from seats and teachers, so more
// teachers make the day shorter. That is no reason to take away a time somebody has: the end
// of the last booked talk is kept in session_day_config.keep. An end typed by the admin counts
// as it is. Changes `settings`, returns true when it did.
function holdDay(was, settings, regs) {
  let dc = {};
  try { dc = JSON.parse(settings.session_day_config || "{}") || {}; } catch (e) {}
  const had = String(dc.keep || ""), sessions = parseSessions(settings), first = sessions.find((s) => s.speaking), home = sessionFinder(was, settings);
  delete dc.keep;
  if (first && !(dc.dayCloseOverride && dc.dayClose)) {
    const auto = speakingEnd(sessions);
    let end = auto;
    for (const r of regs) {
      const t = normalizeTimeLabel(r.SpeakingTime || r.speakingtime), s = t && home(plainLabel(r.Session || r.session));
      if (s && s.speaking) end = Math.max(end, getSessionMinutes(t) + first.sdur);
    }
    if (end > auto && end < 24 * 60) dc.keep = formatMinutesToHHMM(end);
  }
  if (String(dc.keep || "") === had) return false;
  settings.session_day_config = JSON.stringify(dc);
  return true;
}

// Changes the rows in `regs` and returns {moves, stuck, changed}.
function planSeatMoves(regs, was, settings, crowd, nowMs) {
  const out = { moves: [], stuck: [], sorry: [], changed: false }, now = nowMs || Date.now(), anchor = testAnchor(settings);
  const sessions = parseSessions(settings);
  if (String(settings.registration_mode || "").trim() === "regular" || !sessions.length || (anchor && testDayIsOver(anchor, now))) return out;
  const grid = speakingGrid(sessions, settings), cap = poolSize(settings);
  const local = new Date(now + UZT_OFFSET_MS), clock = daysUntilTest(settings, now) === 0 ? local.getUTCHours() * 60 + local.getUTCMinutes() : -1;
  const same = sameTime, home = sessionFinder(was, settings), far = (a, b) => Math.abs(getSessionMinutes(a) - getSessionMinutes(b));
  const byAge = (a, b) => (a.r.Confirmed === true ? 0 : 1) - (b.r.Confirmed === true ? 0 : 1) || String(a.r.Timestamp || "").localeCompare(String(b.r.Timestamp || "")) || a.cn.localeCompare(b.cn);
  const nearest = (s, from, used) => (grid[s.id] || []).filter((t) => (used[t] || 0) < cap && getSessionMinutes(t) > clock).sort((a, b) => far(a, from) - far(b, from) || (a < b ? -1 : 1))[0] || "";

  const list = regs.map((r) => ({ r, cn: cnOf(r), label: plainLabel(r.Session || r.session), speak: normalizeTimeLabel(r.SpeakingTime || r.speakingtime) })).filter((x) => normalizeTimeLabel(x.label));
  for (const x of list) {
    x.begun = getSessionMinutes(x.label) <= clock || (!!x.speak && getSessionMinutes(x.speak) <= clock);
    x.s = x.begun ? null : home(x.label);
  }
  // Their session was taken away: the nearest one with a free seat, of the same kind if there is one.
  const held = (s) => list.filter((x) => (x.s ? x.s.id === s.id : same(x.label, s.label))).length;
  for (const x of list.filter((x) => !x.s && !x.begun).sort(byAge)) {
    const speaks = !!x.speak;
    x.s = sessions.filter((s) => held(s) < s.seats && getSessionMinutes(s.label) > clock).sort((a, b) => (a.speaking === speaks ? 0 : 1) - (b.speaking === speaks ? 0 : 1) || far(a.label, x.label) - far(b.label, x.label))[0] || null;
    x.away = true;
    if (!x.s) x.stuck = "session";
  }
  // Who keeps their speaking time, then a new one for the rest, the earliest first.
  const used = {}, lost = [], take = (t) => { if (t) used[t] = (used[t] || 0) + 1; };
  for (const x of list) if (x.begun) take(x.speak);
  for (const x of list.filter((x) => x.s).sort(byAge)) {
    if (!x.s.speaking) { x.to = ""; continue; }
    if (!x.speak && !x.away) { x.to = ""; continue; } // they choose it themselves, the page asks for it
    const there = !!x.speak && (grid[x.s.id] || []).includes(x.speak);
    if (there && (!crowd || (used[x.speak] || 0) < cap)) { x.to = x.speak; take(x.speak); } else { x.crowd = there; lost.push(x); }
  }
  for (const x of lost.sort((a, b) => (a.speak || a.label).localeCompare(b.speak || b.label) || byAge(a, b))) {
    x.to = nearest(x.s, x.speak || x.label, used);
    if (x.to) take(x.to); else { x.stuck = "speaking"; x.to = x.speak; }
  }

  const set = (r, s, speak) => {
    const main = s.label + " (est.)";
    r.Session = main;
    r.SpeakingTime = r.speakingtime = speak ? speak + " (est.)" : "";
    r.MainTime = r.maintime = speak ? main : "";
    r.ExamType = speak ? (getSessionMinutes(speak) < getSessionMinutes(s.label) ? "Speaking" : "Main") : "";
  };
  for (const x of list) {
    // The confirmed seat kept beside a change that waits for the bot has to exist too.
    const kept = x.r.Before && typeof x.r.Before === "object" ? x.r.Before : null, ks = kept && !x.begun ? home(plainLabel(kept.Session)) || x.s : null;
    if (ks) {
      const t = normalizeTimeLabel(kept.SpeakingTime), ok = !t || (ks.speaking && (grid[ks.id] || []).includes(t));
      if (!ok || plainLabel(kept.Session) !== ks.label) { set(kept, ks, ok ? t : ks.speaking ? nearest(ks, t, used) : ""); out.changed = true; }
    }
    if (x.begun) continue;
    const row = { cn: x.cn, name: String(x.r.Name || x.r.name || ""), from: { session: normalizeTimeLabel(x.label), speak: x.speak } };
    if (x.crowd) row.crowd = true;
    if (x.stuck) out.stuck.push(Object.assign(row, { why: x.stuck }));
    const had = x.r.NoSeat || "", need = x.stuck === "session" ? "session" : x.stuck && (!x.crowd || plainLabel(x.r.Session || x.r.session) !== x.s.label) ? "speaking" : "";
    if (had !== need) {
      if (need) { x.r.NoSeat = need; out.sorry.push(row); } else delete x.r.NoSeat;
      out.changed = true;
      if (need) row.sorry = need;
      else if (had === "session") row.back = true;
    }
    if (row.back && plainLabel(x.r.Session || x.r.session) === x.s.label && x.to === x.speak) out.moves.push(Object.assign(row, { to: row.from })); // the session is there again
    if (!x.s || (plainLabel(x.r.Session || x.r.session) === x.s.label && x.to === x.speak)) continue;
    set(x.r, x.s, x.to);
    out.changed = true;
    const to = { session: normalizeTimeLabel(x.s.label), speak: x.to };
    if (!x.stuck && (to.session !== row.from.session || to.speak !== row.from.speak)) out.moves.push(Object.assign(row, { to }));
    else if (x.stuck && to.session !== row.from.session) row.to = to;
  }
  return out;
}

async function applySeatMoves(env, was, settings, crowd) {
  const db = env.MOCK_DB, moved = {}, sorry = {};
  let stuck = [];
  // A second look: somebody may have booked one of the old times in the meantime.
  for (let round = 0; round < 2; round++) {
    const regs = await readRegistrations(db), plan = planSeatMoves(regs, round ? settings : was, settings, crowd);
    stuck = plan.stuck;
    if (!plan.changed) break;
    await db.put("Registrations", JSON.stringify(regs));
    for (const m of plan.moves) moved[m.cn] = Object.assign({}, m, moved[m.cn] ? { from: moved[m.cn].from } : {});
    for (const m of plan.sorry) sorry[m.cn] = m;
    for (const m of plan.moves) delete sorry[m.cn];
  }
  const moves = Object.values(moved), sorries = Object.values(sorry);
  if (!moves.length && !sorries.length) return { moves, stuck, sorry: [], told: [], failed: [], left: 0 };
  // Kept in the store until sent, so a message is not lost when this request is cut short.
  const waiting = (await db.get("MoveNotices", "json")) || {};
  for (const m of moves) waiting[m.cn] = { from: waiting[m.cn] ? waiting[m.cn].from : m.from, to: m.to, at: Date.now(), ...(m.back ? { back: true } : {}) };
  for (const m of sorries) waiting[m.cn] = { from: m.from, to: m.to || null, at: Date.now(), sorry: m.sorry };
  await db.put("MoveNotices", JSON.stringify(waiting));
  const copies = sentCopies(db, env.BOT_TOKEN), sent = await sendMoveNotices(env, copies), untold = moves.concat(sorries).filter((m) => sent.failed.includes(m.cn));
  const line = (m) => "• " + escHtml(m.name) + " · <code>" + m.cn + "</code>: " + (m.from.session !== m.to.session ? "session " + m.from.session + " → " + m.to.session + (m.to.speak ? ", " : "") : "") +
    (m.to.speak ? "speaking " + (m.from.speak && m.from.speak !== m.to.speak ? m.from.speak + " → " : "") + m.to.speak : m.from.speak ? ", no speaking" : "");
  const some = (l, f) => l.slice(0, 30).map(f).join("\n") + (l.length > 30 ? "\n… and " + (l.length - 30) + " more" : "");
  const nowhere = sorries.filter((m) => m.sorry === "session"), silent = sorries.filter((m) => m.sorry !== "session"), who = (m) => "• " + escHtml(m.name) + " · <code>" + m.cn + "</code>, " + m.from.session + (m.from.speak ? ", speaking " + m.from.speak : "");
  const lines = [];
  if (moves.length) lines.push("🕒 <b>" + moves.length + (moves.length === 1 ? " seat was" : " seats were") + " moved</b>\n" + (moves.some((m) => m.crowd) ? "There are fewer teachers now, so not everybody could keep their time." : "Their time is not in the timetable any more.") + "\n\n" + some(moves, line));
  if (nowhere.length) lines.push("😔 <b>No seat left for " + nowhere.length + (nowhere.length === 1 ? " person" : " people") + "</b>\nTheir session was removed and the others are full. They got an apology and will get the next free seat.\n\n" + some(nowhere, who));
  if (silent.length) lines.push("😔 <b>No free speaking time for " + silent.length + (silent.length === 1 ? " person" : " people") + "</b>\nThey got an apology and will get the next free time.\n\n" + some(silent, who));
  const older = stuck.filter((m) => !sorry[m.cn]);
  await tellAdmins(env, lines.join("\n\n") +
    (untold.length ? "\n\n📵 <b>Not told, please call them:</b>\n" + some(untold, (m) => "• " + escHtml(m.name) + " · <code>" + m.cn + "</code>") : "") +
    (older.length ? "\n\n⚠️ <b>Still no free time for:</b>\n" + some(older, (m) => "• " + escHtml(m.name) + " · <code>" + m.cn + "</code>") : ""));
  await copies.send(); // after the summary
  return { moves, stuck, sorry: sorries.map((m) => m.cn), told: sent.told, failed: sent.failed, left: sent.left };
}

const NOTICE_BATCH = 20;
async function sendMoveNotices(env, held) {
  const copies = held || sentCopies(env.MOCK_DB, env.BOT_TOKEN);
  const db = env.MOCK_DB, waiting = (await db.get("MoveNotices", "json")) || {}, cns = Object.keys(waiting).slice(0, NOTICE_BATCH), out = { told: [], failed: [], left: 0 };
  if (!cns.length || !env.BOT_TOKEN) return out;
  // Taken off the list first: a message sent twice is worse than one the admin is told about.
  const later = Object.assign({}, waiting);
  for (const cn of cns) delete later[cn];
  await db.put("MoveNotices", JSON.stringify(later));
  out.left = Object.keys(later).length;
  const regs = await readRegistrations(db), users = (await db.get("TelegramUsers", "json")) || {}, settings = await readSettings(db);
  const closed = registrationClosed(settings), date = testDateLabel(settings), button = closed ? null : await appButton(env, "Choose another time");
  await Promise.all(cns.map(async (cn) => {
    const row = regs.find((r) => cnOf(r) === cn), n = waiting[cn];
    if (!row || (n.sorry ? row.NoSeat !== n.sorry : !n.back && n.from.session === n.to.session && n.from.speak === n.to.speak)) return; // cancelled, or settled meanwhile
    const change = (icon, label, a, b) => icon + " " + label + ": " + (a === b ? "<b>" + b + "</b> (as before)" : (a ? "<s>" + a + "</s> → " : "") + "<b>" + b + "</b>") + "\n";
    const person = "👤 " + escHtml(row.Name || row.name || "") + "\n" + (date ? "📅 " + escHtml(date) + "\n" : "");
    const text = n.sorry === "session" ? "😔 <b>We are sorry: your session was cancelled</b>\n\nThe test centre had to cancel the session you registered for, and the other sessions are full, so you have no seat now. We apologise for this.\n\n" +
      person + "📝 Test: <s>" + n.from.session + "</s>\n" + (n.from.speak ? "🗣 Speaking: <s>" + n.from.speak + "</s>\n" : "") +
      "\nYou don't have to do anything. If a seat becomes free, we give it to you and write to you here. If you have a question, please contact the test centre."
      : n.sorry ? "😔 <b>We are sorry: there is no free speaking time for you</b>\n\nThe test centre changed the timetable, your earlier speaking time is gone and all the others are taken. We apologise for this.\n\n" +
      person + change("📝", "Test", n.from.session, (n.to || n.from).session) + "🗣 Speaking: <s>" + n.from.speak + "</s>\n" +
      "\nPlease come to your test as planned. If a speaking time becomes free, we give it to you and write to you here. If you have a question, please contact the test centre."
      : n.back ? "🎉 <b>You have a seat again</b>\n\nThank you for waiting, and sorry once more. Your new time:\n\n" +
      person + "📝 Test: <b>" + n.to.session + "</b>\n" + (n.to.speak ? "🗣 Speaking: <b>" + n.to.speak + "</b>\n" : "") + (button ? "\nDoes it not suit you? Choose another free time below." : "\nIf you can't come at this time, please tell the test centre.")
      : "🕒 <b>Your " + (n.from.session === n.to.session ? "speaking time" : "test time") + " has changed</b>\n\nThe test centre changed the timetable, and your earlier time is not free any more. We moved you to the nearest free one.\n\n" +
      person + change("📝", "Test", n.from.session, n.to.session) +
      (n.to.speak ? change("🗣", "Speaking", n.from.speak, n.to.speak) : n.from.speak ? "🗣 Speaking: not part of your session any more\n" : "") +
      (button ? "\nDoes it not suit you? Choose another free time below." : "\nIf you can't come at this time, please tell the test centre.");
    const b = n.sorry === "session" ? { text: "I don't want to wait, cancel", callback_data: "cx:" + cn } : n.sorry ? null : button;
    let ok = false;
    for (const c of regChats(users, row)) {
      try { const r = await sendTelegram(env.BOT_TOKEN, "sendMessage", Object.assign({ chat_id: c, text, parse_mode: "HTML" }, b ? { reply_markup: { inline_keyboard: [[b]] } } : {})); if (r && r.ok) ok = true; }
      catch (e) { console.error("New time not told to candidate " + cn, String(e)); }
    }
    (ok ? out.told : out.failed).push(cn);
    if (ok) copies.add(n.sorry === "session" ? "No seat left" : n.sorry ? "No speaking time left" : n.back ? "Seat found again" : n.from.session === n.to.session ? "Speaking time changed" : "Test time changed", text, row, b ? { buttons: { inline_keyboard: [[b]] } } : null);
  }));
  if (!held) await copies.send();
  return out;
}

function ticketOf(r) {
  const strip = (v) => String(v || "").replace(/ \(est\.\)$/, "");
  return {
    cn: cnOf(r), name: String(r.Name || r.name || ""), phone: formatPhoneForSheet(r.Phone || r.phone), school: String(r.School || r.school || ""),
    session: strip(r.Session || r.session), speak: r.NoSeat === "speaking" ? "" : normalizeTimeLabel(r.SpeakingTime || r.speakingtime), confirmed: r.Confirmed === true, noSeat: r.NoSeat || "",
  };
}

// `known` carries what this request has just written: KV may still answer with
// the older value for a moment.
async function miniState(db, user, known) {
  const k = known || {};
  const settings = await readSettings(db);
  const texts = await loadBotTexts(db);
  const rec = k.rec || (await tgRecord(db, user.id));
  const gone = k.dropped || (k.row && cnOf(k.row));
  const regs = (await readRegistrations(db)).filter((r) => cnOf(r) !== gone).concat(k.row || []);
  const mine = regsOfChat(regs, user.id, rec, (await db.get("TelegramUsers", "json")) || {});
  const access = await chatAccess(db, user.id, rec);
  const cns = new Set(access.cns);
  const catalog = await loadCatalog(db);
  const titles = Object.fromEntries(catalog.map((t) => [String(t.id), String(t.title || t.id)]));
  const rows = (await allResultRows(db)).filter((r) => cns.has(String(r.CandidateNumber || "").trim()) && hasAnyScore(r)).sort((a, b) => rowTime(b) - rowTime(a));
  const sessions = parseSessions(settings);
  const grid = speakingGrid(sessions, settings);
  const cap = speakingSlotTeachers(sessions.map((s) => ({ speakingEnabled: s.speaking, teachers: s.teachers })));
  const regular = String(settings.registration_mode || "").trim() === "regular";
  const held = (label) => regs.filter((r) => String(r.Session || r.session || "").replace(/ \(est\.\)$/, "").trim() === label).length;
  const plain = (html) => String(html).replace(/<[^>]+>/g, "").replace(/\s*\(?Open in Google Maps\)?/i, "").trim();
  return {
    ok: true,
    user: { first: String(user.first_name || ""), last: String(user.last_name || "") },
    phone: rec.p ? formatPhoneForSheet(rec.p) : "",
    regular, closed: registrationClosed(settings), deadline: settings.deadline || "",
    testDate: testDateLabel(settings), weekday: testWeekday(settings), days: daysUntilTest(settings),
    arrival: regular ? buildRegularCtx(settings).arrivalDisplay : "", instructions: regular ? String(settings.regular_instructions || "") : "",
    sessions: regular ? [] : sessions.map((s) => ({
      id: s.id, label: s.label, period: s.period, seats: s.seats, left: Math.max(0, s.seats - held(s.label)),
      end: formatMinutesToHHMM(getSessionMinutes(s.label) + s.dur), speaking: s.speaking, sdur: s.sdur,
      slots: (grid[s.id] || []).map((t) => ({ t, left: Math.max(0, cap - countSpeakingHolders(regs, t)) })),
    })),
    mine: mine.map(ticketOf),
    canAdd: mine.length < MAX_REGS_PER_CHAT,
    results: rows.map((r) => Object.assign(publicRow(r, titles), { name: (access.dir[String(r.CandidateNumber).trim()] || {}).name || String(r.Name || "") })),
    stats: historyStats(rows.slice().reverse()),
    location: plain(texts.bot_text_location),
    map: (String(texts.bot_text_location).match(/href=['"](https:\/\/[^'"]+)/) || [])[1] || "",
    rules: plain(texts.bot_text_rules),
  };
}

// Shared by the website form and the mini app: one place that adds or updates a
// row, takes the seat, and gives it back when two people took it at once.
async function saveRegistration(db, rows, usedNumbers, payload, existingRow, owner) {
  let cn, before = null;
  if (existingRow) {
    before = JSON.stringify(existingRow);
    cn = cnOf(existingRow) || generateUniqueCandidateNumber(rows, usedNumbers);
    ["Session", "SpeakingTime", "MainTime", "ExamType", "Phone", "School", "Instructions", "RegistrationMode"].forEach((k) => {
      if (payload[k] !== undefined) existingRow[k] = payload[k];
    });
    // Keep the lowercase mirrors some paths rely on in sync.
    if (payload.SpeakingTime !== undefined) existingRow.speakingtime = payload.SpeakingTime;
    if (payload.MainTime !== undefined) existingRow.maintime = payload.MainTime;
    existingRow.Timestamp = payload.Timestamp || new Date().toISOString();
    existingRow.CandidateNumber = cn;
    delete existingRow.NoSeat; // they chose a time themselves
    if (!existingRow.LinkToken) existingRow.LinkToken = newLinkToken();
    if (!owner) {
      if (existingRow.Confirmed === true) existingRow.Before = seatBefore(JSON.parse(before));
      existingRow.Confirmed = false; // slots changed → confirm in the bot again
      existingRow.PendingSince = new Date().toISOString(); // server clock: the hold starts now
      delete existingRow.Fresh; // whoever repeats a registration gets no results with it
    }
  } else {
    cn = generateUniqueCandidateNumber(rows, usedNumbers);
    // Only the server decides these, whatever the request says.
    ["TgChats", "Attending", "Before", "NoSeat", "candidatenumber", "confirmed"].forEach((k) => { delete payload[k]; });
    payload.CandidateNumber = cn;
    payload.Confirmed = false; // from the website: complete only after the bot link
    payload.PendingSince = new Date().toISOString();
    payload.LinkToken = newLinkToken();
    if (owner) delete payload.Fresh; else payload.Fresh = true;
    rows.push(payload);
  }
  const row = existingRow || payload;
  if (owner) {
    row.Confirmed = true;
    delete row.Before;
    row.TgChats = [owner].concat((row.TgChats || []).filter((c) => c !== owner)).slice(0, 3);
  }
  // The store refuses the seat when somebody else took the last one a moment ago.
  const full = await db.put("Registrations", JSON.stringify(rows), { guard: seatGuard(await readSettings(db), row) });
  if (full !== undefined) return { cn, row, lost: full };

  // Without the store (KV alone) the later of two requests gives the seat back afterwards.
  let lost = "";
  try { lost = (await releaseOverbookedSlot(db, cn)) ? "SPEAKING_SLOT_FULL" : ""; } catch (e) { console.warn("Slot convergence check skipped:", e); }
  if (lost && before) {
    const now = await readRegistrations(db);
    now.push(JSON.parse(before)); // they keep the seat they had before the change
    await db.put("Registrations", JSON.stringify(now));
  }
  return { cn, row, lost };
}

async function miniRegister(db, user, body) {
  const settings = await readSettings(db);
  if (registrationClosed(settings)) return { error: "CLOSED" };
  await purgeExpiredPending(db);
  const rows = await readRegistrations(db);
  const rec = await tgRecord(db, user.id);
  const mine = regsOfChat(rows, user.id, rec, (await db.get("TelegramUsers", "json")) || {});
  const editing = body.cn ? mine.find((r) => cnOf(r) === String(body.cn)) : null;
  if (body.cn && !editing) return { error: "NOT_FOUND" };

  const name = editing ? String(editing.Name || editing.name) : String(body.name || "").replace(/[^a-zA-Z '\-]/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (name.length < 2) return { error: "NAME" };
  const phone9 = editing ? normPhone9(editing.Phone || editing.phone) : normPhone9(body.phone) || rec.p;
  if (!editing) {
    if (phoneIssue(phone9)) return { error: "PHONE" };
    const same = rows.find((r) => normPhone9(r.Phone || r.phone) === phone9 && String(r.Name || r.name || "").trim().toLowerCase() === name.toLowerCase());
    if (same) return { error: mine.indexOf(same) !== -1 ? "ALREADY_YOURS" : "TAKEN_BY_OTHER_CHAT" };
    if (mine.length >= MAX_REGS_PER_CHAT) return { error: "TOO_MANY" };
  }

  const payload = { Timestamp: new Date().toISOString(), Name: name, Phone: "998" + phone9, School: editing ? editing.School : body.school === "adam_johns" ? "Adam & John's" : "Other" };
  if (String(settings.registration_mode || "").trim() === "regular") {
    if (editing) return { error: "NOTHING_TO_CHANGE" };
    const t = Date.parse(settings.regular_arrival_at || "");
    const local = Number.isFinite(t) ? new Date(t + UZT_OFFSET_MS) : null;
    payload.Session = local ? "Regular @ " + formatMinutesToHHMM(local.getUTCHours() * 60 + local.getUTCMinutes()) : "Regular";
  } else {
    const sessions = parseSessions(settings);
    const s = sessions.find((x) => x.id === String(body.sessionId || ""));
    if (!s) return { error: "SESSION_NOT_FOUND" };
    payload.Session = s.label + " (est.)";
    if (s.speaking) {
      const speak = normalizeTimeLabel(body.speak);
      if (!speak || (speakingGrid(sessions, settings)[s.id] || []).indexOf(speak) === -1) return { error: "SPEAKING_NEEDED" };
      payload.ExamType = getSessionMinutes(speak) < getSessionMinutes(s.label) ? "Speaking" : "Main";
      payload.SpeakingTime = speak + " (est.)";
      payload.MainTime = s.label + " (est.)";
    } else if (editing) {
      payload.ExamType = payload.SpeakingTime = payload.MainTime = "";
    }
    const conflict = await validateScheduling(db, rows.filter((r) => r !== editing), payload);
    if (conflict) return { error: conflict };
  }

  const usedNumbers = (await db.get("CandidateLedger", "json")) || {};
  const saved = await saveRegistration(db, rows, usedNumbers, payload, editing, user.id);
  if (saved.lost) return { error: saved.lost };
  if (!editing) await grantResults(db, user.id, saved.cn);
  return { cn: saved.cn, row: saved.row, edited: !!editing };
}

async function tellRegistered(env, chat, row, edited) {
  const settings = await readSettings(env.MOCK_DB), texts = await loadBotTexts(env.MOCK_DB);
  const text = registrationText(row, settings, texts, edited ? texts.bot_text_registration_updated_prefix : texts.bot_text_registration_success_prefix);
  await sendTelegram(env.BOT_TOKEN, "sendMessage", { chat_id: chat, parse_mode: "HTML", disable_web_page_preview: true, reply_markup: getReplyKeyboard(), text });
  await announceRegistration(env, settings, row, edited ? "Registration changed" : "New registration", text);
}

async function handleTgApi(request, env, subPath, body, ctx) {
  const db = env.MOCK_DB, token = env.BOT_TOKEN;
  const params = await verifyTelegramData(request.headers.get("X-Telegram-Init-Data") || "", token);
  let user = null;
  try { user = JSON.parse(params.get("user")); } catch (e) {}
  if (!user || !Number.isSafeInteger(user.id)) return jsonResp({ ok: false, error: "OPEN_IN_TELEGRAM" }, 401);
  const b = body || {};
  const later = (p) => ctx.waitUntil(p.catch((e) => console.error("mini app follow-up failed", String(e))));
  if (subPath === "/tg/state") return jsonResp(await miniState(db, user), 200);
  if (request.method !== "POST") return jsonResp({ ok: false, error: "POST" }, 405);

  // Telegram signs the shared contact the same way as the launch data.
  if (subPath === "/tg/phone") {
    const signed = await verifyTelegramData(String(b.contact || ""), token);
    let c = null;
    try { c = JSON.parse(signed.get("contact")); } catch (e) {}
    if (!c || c.user_id !== user.id) return jsonResp({ ok: false, error: "NOT_YOUR_NUMBER" }, 400);
    const phone9 = uzbekPhone9(c.phone_number);
    if (!phone9) return jsonResp({ ok: false, error: "FOREIGN_NUMBER" }, 400);
    const rec = await rememberVerifiedPhone(db, user.id, phone9, [user.first_name, user.last_name].filter(Boolean).join(" "));
    return jsonResp(await miniState(db, user, { rec }), 200);
  }

  if (subPath === "/tg/register") {
    const r = await miniRegister(db, user, b);
    if (r.error) return jsonResp({ ok: false, error: r.error, state: await miniState(db, user) }, 409);
    later(tellRegistered(env, user.id, r.row, r.edited));
    if (env.ACCOUNTS) later(askAccounts(env, { op: "seen", user: accountUser(user) }));
    return jsonResp({ ok: true, cn: r.cn, state: await miniState(db, user, { row: r.row }) }, 200);
  }

  const cn = String(b.cn || "").trim();
  if (subPath === "/tg/cancel" || subPath === "/tg/confirm") {
    const rec = await tgRecord(db, user.id);
    const row = regsOfChat(await readRegistrations(db), user.id, rec, (await db.get("TelegramUsers", "json")) || {}).find((r) => cnOf(r) === cn);
    if (!row) return jsonResp({ ok: false, error: "NOT_FOUND" }, 404);
    if (subPath === "/tg/confirm") {
      const row2 = await confirmFromChat(db, token, user.id, env, cn);
      return jsonResp({ ok: true, state: await miniState(db, user, { row: row2 || row }) }, 200);
    } else {
      await removeRegistration(db, cn);
      later((async () => {
        await sendTelegram(token, "sendMessage", { chat_id: user.id, text: (await loadBotTexts(db)).bot_text_cancellation, parse_mode: "HTML" });
        await announceCancel(env, row);
      })());
    }
    return jsonResp({ ok: true, state: await miniState(db, user, { dropped: cn }) }, 200);
  }

  if (subPath === "/tg/document") {
    const access = await chatAccess(db, user.id);
    if (access.cns.indexOf(cn) === -1) return jsonResp({ ok: false, error: "NOT_YOURS" }, 403);
    later(deliverDocument(db, token, user.id, env, cn).then((r) => r === "sent" ? null : sendTelegram(token, "sendMessage", {
      chat_id: user.id, text: r === "none" ? "The result document of candidate " + cn + " is not ready yet." : "The result document could not be loaded just now. Please try again in a few minutes.",
    })));
    return jsonResp({ ok: true }, 200);
  }
  return jsonResp({ ok: false, error: "UNKNOWN" }, 404);
}

// ============================================================
// ACCOUNTS — /api/account/*
// An account is a Telegram account: the bot is the only way in, so there are no
// passwords to keep. The website asks for a sign-in id, the bot answers "Start w<id>"
// with a button that carries a one-time key, and the browser that opens the button is
// signed in. On another device a one-time code from the bot does the same.
// People, sessions and the marks of every question live in one SQLite Durable Object.
// Only SHA-256 hashes of keys, codes and session tokens are stored.
// ============================================================
const SIGNIN_MS = 10 * 60 * 1000, SESSION_MS = 90 * 24 * 3600 * 1000, SESSION_COOKIE = "mf_s";
const SIGNIN_RE = /^w[A-Za-z0-9]{20}$/;
const NEXT_PAGES = ["/me", "/register", "/results", "/teacher"];

function randomText(n, abc) {
  const set = abc || "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  // Bytes past the last full round are thrown away, so every character is as likely as any other.
  while (out.length < n) for (const b of crypto.getRandomValues(new Uint8Array(n * 2))) if (b < 256 - (256 % set.length) && out.length < n) out += set[b % set.length];
  return out;
}
async function sha256Text(v) { return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(v))))); }

export class Accounts {
  constructor(state) {
    this.state = state; this.sql = state.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, name TEXT, username TEXT, created INTEGER, seen INTEGER)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS sessions (h TEXT PRIMARY KEY, uid INTEGER, created INTEGER, seen INTEGER, device TEXT)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS signins (id TEXT PRIMARY KEY, created INTEGER, next TEXT, stage TEXT)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS keys (h TEXT PRIMARY KEY, uid INTEGER, until INTEGER, next TEXT, signin TEXT, twin TEXT)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS misses (who TEXT, at INTEGER)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS answers (attempt TEXT, module TEXT, cn TEXT, test TEXT, at INTEGER, marks TEXT, PRIMARY KEY (attempt, module))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS teachers (uid INTEGER PRIMARY KEY, since INTEGER)`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS answers_cn ON answers (cn)`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS sessions_uid ON sessions (uid)`);
  }
  all(q, ...a) { return this.sql.exec(q, ...a).toArray(); }
  async fetch(request) {
    try {
      const b = await request.json(), op = "do_" + b.op;
      if (typeof this[op] !== "function") return new Response("{}", { status: 400 });
      return new Response(JSON.stringify({ value: this[op](b, Date.now()) }));
    } catch (e) { console.error("Accounts failed", String(e)); return new Response(JSON.stringify({ error: String(e) }), { status: 500 }); }
  }
  tidy(now) {
    this.sql.exec("DELETE FROM signins WHERE created < ?", now - SIGNIN_MS);
    this.sql.exec("DELETE FROM keys WHERE until < ?", now);
    this.sql.exec("DELETE FROM misses WHERE at < ?", now - 15 * 60 * 1000);
    this.sql.exec("DELETE FROM sessions WHERE seen < ?", now - SESSION_MS);
  }
  do_start(b, now) {
    this.tidy(now);
    if (this.all("SELECT COUNT(*) AS n FROM signins")[0].n > 3000) return { error: "BUSY" };
    this.sql.exec("INSERT INTO signins VALUES (?, ?, ?, 'open')", b.id, now, b.next);
    return { ok: true };
  }
  do_wait(b, now) {
    const s = this.all("SELECT stage FROM signins WHERE id = ? AND created > ?", b.id, now - SIGNIN_MS)[0];
    return { stage: s ? s.stage : "gone" };
  }
  // The bot vouches for this person: remember them and issue the key and the code.
  do_issue(b, now) {
    this.tidy(now);
    let next = b.next || "/me";
    if (b.signin) {
      const s = this.all("SELECT next, stage FROM signins WHERE id = ?", b.signin)[0];
      if (!s || s.stage === "done") return { error: "GONE" };
      next = s.next;
      this.sql.exec("UPDATE signins SET stage = 'asked' WHERE id = ?", b.signin);
    }
    this.sql.exec("INSERT INTO users VALUES (?1, ?2, ?3, ?4, ?4) ON CONFLICT(id) DO UPDATE SET name = ?2, username = ?3", b.user.id, b.user.name, b.user.username, now);
    // The key and the code are one ticket: using either ends both.
    for (const [h, twin] of [[b.key, b.code], [b.code, b.key]]) if (h) this.sql.exec("INSERT OR REPLACE INTO keys VALUES (?, ?, ?, ?, ?, ?)", h, b.user.id, now + SIGNIN_MS, next, b.signin || "", twin || "");
    return { ok: true, next };
  }
  do_enter(b, now) {
    this.tidy(now);
    const n = (q, ...a) => this.all("SELECT COUNT(*) AS n FROM misses" + q, ...a)[0].n;
    if (b.typed && (n(" WHERE who = ?", b.who) >= 8 || n("") >= 300)) return { error: "TOO_MANY" };
    const k = this.all("SELECT * FROM keys WHERE h = ?", b.h)[0];
    if (!k) { if (b.typed) this.sql.exec("INSERT INTO misses VALUES (?, ?)", b.who, now); return { error: "WRONG" }; }
    this.sql.exec("DELETE FROM keys WHERE h = ? OR h = ?", k.h, k.twin);
    if (k.signin) this.sql.exec("UPDATE signins SET stage = 'done' WHERE id = ?", k.signin);
    this.sql.exec("INSERT INTO sessions VALUES (?, ?, ?, ?, ?)", b.session, k.uid, now, now, b.device);
    this.sql.exec("DELETE FROM sessions WHERE uid = ?1 AND h NOT IN (SELECT h FROM sessions WHERE uid = ?1 ORDER BY seen DESC LIMIT 20)", k.uid);
    return { ok: true, next: k.next === "/me" && this.do_teacher({ uid: k.uid }) ? "/teacher" : k.next };
  }
  // Somebody who came in through Telegram's own window: an account too, written only when new or renamed.
  do_seen(b, now) {
    this.sql.exec("INSERT INTO users VALUES (?1, ?2, ?3, ?4, ?4) ON CONFLICT(id) DO UPDATE SET name = ?2, username = ?3 WHERE name <> ?2 OR username <> ?3", b.user.id, b.user.name, b.user.username, now);
    return { ok: true };
  }
  do_teacher(b) { return this.all("SELECT uid FROM teachers WHERE uid = ?", b.uid).length > 0; }
  do_people() {
    const on = new Set(this.all("SELECT uid FROM teachers").map((t) => t.uid));
    return this.all("SELECT * FROM users ORDER BY created DESC LIMIT 5000").map((u) => ({ id: u.id, name: u.name, username: u.username, created: u.created, seen: u.seen, teacher: on.has(u.id) }));
  }
  do_setteacher(b, now) {
    if (!this.all("SELECT id FROM users WHERE id = ?", b.uid).length) return { error: "NOT_FOUND" };
    const was = this.do_teacher(b);
    if (b.on && !was) this.sql.exec("INSERT INTO teachers VALUES (?, ?)", b.uid, now);
    if (!b.on && was) this.sql.exec("DELETE FROM teachers WHERE uid = ?", b.uid);
    return { ok: true, changed: was !== !!b.on };
  }
  do_who(b, now) {
    const u = this.all("SELECT u.*, s.seen AS last FROM sessions s JOIN users u ON u.id = s.uid WHERE s.h = ?", b.h)[0];
    if (!u || now - u.last > SESSION_MS) return null;
    if (now - u.last > 3600 * 1000) { this.sql.exec("UPDATE sessions SET seen = ? WHERE h = ?", now, b.h); this.sql.exec("UPDATE users SET seen = ? WHERE id = ?", now, u.id); }
    return { id: u.id, name: u.name, username: u.username, created: u.created, teacher: this.do_teacher({ uid: u.id }) };
  }
  do_devices(b) { return this.all("SELECT h, created, seen, device FROM sessions WHERE uid = ? ORDER BY seen DESC", b.uid).map((s) => ({ created: s.created, seen: s.seen, device: s.device, here: s.h === b.h })); }
  do_out(b) {
    if (b.uid) this.sql.exec("DELETE FROM sessions WHERE uid = ?", b.uid); else this.sql.exec("DELETE FROM sessions WHERE h = ?", b.h);
    return { ok: true };
  }
  do_remove(b) {
    for (const t of ["sessions", "keys", "teachers"]) this.sql.exec("DELETE FROM " + t + " WHERE uid = ?", b.uid);
    this.sql.exec("DELETE FROM users WHERE id = ?", b.uid);
    return { ok: true };
  }
  do_mark(b, now) {
    // Every step of a test sends all its marks again: a line that has not changed is not written again.
    for (const m in b.marks) {
      this.sql.exec("INSERT INTO answers VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT(attempt, module) DO UPDATE SET marks = ?6 WHERE cn = ?3 AND test = ?4 AND marks <> ?6", b.attempt, m, b.cn, b.test, now, JSON.stringify(b.marks[m]));
    }
    return { ok: true };
  }
  do_dump() { return { users: this.all("SELECT * FROM users"), answers: this.all("SELECT * FROM answers"), teachers: this.all("SELECT * FROM teachers") }; }
  // All or nothing: a fault half way leaves everything as it was.
  do_load(b) {
    const put = (t, cols, rows) => { for (const x of rows) this.sql.exec(`INSERT INTO ${t} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`, ...cols.map((c) => (x[c] === undefined ? null : x[c]))); };
    this.state.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM users"); this.sql.exec("DELETE FROM answers");
      put("users", ["id", "name", "username", "created", "seen"], b.data.users);
      if (Array.isArray(b.data.teachers)) { this.sql.exec("DELETE FROM teachers"); put("teachers", ["uid", "since"], b.data.teachers); } // copies made before there were teachers change nothing here
      put("answers", ["attempt", "module", "cn", "test", "at", "marks"], b.data.answers);
    });
    return { ok: true };
  }
  do_marks(b) {
    const out = [];
    for (const cn of (b.cns || []).slice(0, 60)) for (const r of this.all("SELECT * FROM answers WHERE cn = ? ORDER BY at", cn)) out.push({ attempt: r.attempt, module: r.module, cn: r.cn, test: r.test, at: r.at, marks: JSON.parse(r.marks) });
    return out;
  }
}

async function askAccounts(env, body) {
  if (!env.ACCOUNTS) throw new Error("ACCOUNTS is not bound");
  const res = await env.ACCOUNTS.get(env.ACCOUNTS.idFromName("main")).fetch("https://accounts/", { method: "POST", body: JSON.stringify(body) });
  if (!res.ok) throw new Error("Accounts answered " + res.status);
  return (await res.json()).value;
}

// What a test page says about each question: [number, question type, 1 right, 0 wrong, 2 left empty].
function cleanMarks(v) {
  const out = {};
  for (const m of ["listening", "reading"]) {
    const list = v && Array.isArray(v[m]) ? v[m] : [], seen = new Set();
    const ok = list.filter((x) => Array.isArray(x) && Number.isInteger(x[0]) && x[0] >= 1 && x[0] <= 40 && /^[a-z-]{2,24}$/.test(String(x[1])) && [0, 1, 2].includes(x[2]) && !seen.has(x[0]) && seen.add(x[0]));
    if (ok.length) out[m] = ok.map((x) => [x[0], x[1], x[2]]).sort((a, b) => a[0] - b[0]);
  }
  return Object.keys(out).length ? out : null;
}

const accountUser = (from) => ({ id: from.id, name: [from.first_name, from.last_name].filter(Boolean).join(" ").slice(0, 80), username: String(from.username || "").slice(0, 40) });

async function issueSignin(env, from, opts) {
  const key = randomText(32), digits = randomText(8, "0123456789");
  const r = await askAccounts(env, Object.assign({ op: "issue", user: accountUser(from), key: await sha256Text(key), code: await sha256Text("code:" + digits) }, opts));
  return r.error ? r : { key, code: digits.slice(0, 4) + " " + digits.slice(4), next: r.next };
}

async function botSignin(db, token, chatId, env, from, signin) {
  const s = await issueSignin(env, from, signin ? { signin } : {});
  if (s.error) {
    await sendTelegram(token, "sendMessage", { chat_id: chatId, text: "This sign-in link is too old or was used already. Press Sign in on the website again, or send /login for a code.", reply_markup: getReplyKeyboard() });
    return;
  }
  const origin = await appOrigin(env);
  await sendTelegram(token, "sendMessage", {
    chat_id: chatId, parse_mode: "HTML", disable_web_page_preview: true,
    text: "👋 <b>" + (signin ? "Almost there" : "Sign in to the website") + "</b>\n\nPress the button to go back to the website. You will be signed in there.\n\n" +
      "Is the website open on another device? Type this code there:\n<code>" + s.code + "</code>\n\n" +
      "Both work once, for 10 minutes. Nobody from the test centre will ask you for the code.",
    reply_markup: { inline_keyboard: [[{ text: "↩️ Back to the website", url: origin + "/in#k=" + s.key }]].concat(await pageButton(env, "Open my page here in Telegram")) },
  });
}

// After a registration was confirmed from the website: the way back to it.
async function botWayBack(token, chatId, env, from) {
  let s = null;
  try { s = await issueSignin(env, from, { next: "/register" }); } catch (e) { console.error("No sign-in with the registration", String(e)); }
  const origin = await appOrigin(env);
  if (!origin) return;
  await sendTelegram(token, "sendMessage", {
    chat_id: chatId, text: "Your seat is waiting on the website too, together with your account.",
    reply_markup: { inline_keyboard: [[{ text: "↩️ Back to the website", url: origin + (s && s.key ? "/in#k=" + s.key : "/register") }]].concat(await pageButton(env, "Open my page here in Telegram")) },
  });
}

function sessionToken(request) {
  const m = new RegExp("(?:^|;\\s*)" + SESSION_COOKIE + "=([A-Za-z0-9]{40})(?:;|$)").exec(request.headers.get("Cookie") || "");
  return m ? m[1] : "";
}
async function sessionUser(request, env) {
  // The page is open in Telegram's own window: Telegram says who it is, nothing is stored.
  const signed = request.headers.get("X-Telegram-Init-Data");
  if (signed) {
    const p = await verifyTelegramData(signed, env.BOT_TOKEN);
    let u = null;
    try { u = JSON.parse(p.get("user")); } catch (e) {}
    return u && Number.isSafeInteger(u.id) ? accountUser(u) : null;
  }
  const t = sessionToken(request);
  return t ? askAccounts(env, { op: "who", h: await sha256Text(t) }) : null;
}
function deviceName(ua) {
  const os = /iPhone|iPad/.test(ua) ? "iPhone or iPad" : /Android/.test(ua) ? "Android phone" : /Windows/.test(ua) ? "Windows computer" : /Mac OS/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux computer" : "Another device";
  const app = /Telegram/i.test(ua) ? "Telegram" : /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /YaBrowser/.test(ua) ? "Yandex" : /Firefox/.test(ua) ? "Firefox" : /Chrome/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : "";
  return os + (app ? ", " + app : "");
}

// The next test, for anybody: date and free seats, no names.
async function publicTest(db) {
  const settings = await readSettings(db), regs = await readRegistrations(db), regular = String(settings.registration_mode || "").trim() === "regular";
  const held = (label) => regs.filter((r) => String(r.Session || r.session || "").replace(/ \(est\.\)$/, "").trim() === label).length;
  const days = daysUntilTest(settings);
  return {
    date: testDateLabel(settings), weekday: testWeekday(settings), days, closed: registrationClosed(settings) || (days !== null && days < 0),
    sessions: regular ? [] : parseSessions(settings).map((s) => ({ label: s.label, end: formatMinutesToHHMM(getSessionMinutes(s.label) + s.dur), seats: s.seats, left: Math.max(0, s.seats - held(s.label)), speaking: s.speaking })),
  };
}

// Everything the personal page needs, asked for at once instead of one after another.
function readTogether(db, keys) {
  const asked = new Map(), get = (k, t) => { const id = k + "|" + (t || ""); if (!asked.has(id)) asked.set(id, db.get(k, t)); return asked.get(id); };
  for (const k of keys) get(k, "json").catch(() => {});
  return { get };
}

async function accountPage(env, user) {
  const db = readTogether(env.MOCK_DB, ["tg:" + user.id, "CandidateLedger", "Registrations", "TestHistory", "Results", "TelegramUsers", "TestCatalog", "LiveResults", "TestAssignments", "Settings"]);
  const access = await chatAccess(db, user.id), cns = new Set(access.cns);
  const regs = await readRegistrations(db);
  const mine = regsOfChat(regs, user.id, access.rec, (await db.get("TelegramUsers", "json")) || {});
  const nameOf = (e) => (access.dir[e.cn] && access.dir[e.cn].name) || e.name || "";
  const own = (await resultEntries(db)).filter((e) => cns.has(e.cn)).slice(0, 60), files = new Set((await papersOf(env, [...new Set(own.map((e) => e.cn))])).map((p) => p.cn + "|" + p.testId));
  const tests = (await withMarks(env, own)).map((t, i) => Object.assign(t, { name: nameOf(own[i]), file: files.has(own[i].cn + "|" + own[i].testId) }));
  return { ok: true, user: { name: user.name, username: user.username, since: user.created }, phone: access.rec.p ? formatPhoneForSheet(access.rec.p) : "", test: await publicTest(db), seats: mine.map(ticketOf), tests };
}

async function handleAccountApi(request, env, url, subPath, body, ctx) {
  const db = env.MOCK_DB, op = subPath.slice("/account/".length), b = body || {};
  const out = (o, status, headers) => new Response(JSON.stringify(o), { status: status || 200, headers: Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, headers) });
  if (!db || !env.ACCOUNTS) return out({ ok: false, error: "NOT_READY" }, 503);
  const cookie = (v, age) => ({ "Set-Cookie": SESSION_COOKIE + "=" + v + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + age + (url.protocol === "https:" ? "; Secure" : "") });

  if (request.method === "GET") {
    if (op === "wait") {
      const id = url.searchParams.get("id") || "";
      return out(SIGNIN_RE.test(id) ? await askAccounts(env, { op: "wait", id }) : { stage: "gone" });
    }
    const user = await sessionUser(request, env);
    if (op === "info") return out({ ok: true, user: user ? { name: user.name, teacher: await isTeacher(env, user) } : null, test: await publicTest(db) });
    if (!user) return out({ ok: false, error: "SIGN_IN" }, 401);
    if (op === "me") {
      if (request.headers.get("X-Telegram-Init-Data")) ctx.waitUntil(askAccounts(env, { op: "seen", user }).catch((e) => console.error("Account not kept", String(e))));
      const page = await accountPage(env, user);
      return out(Object.assign(page, { checking: await lookForMarks(env, ctx, page.tests) }));
    }
    // Their own answers and essays, as a page. It stands alone: nothing in it can act for them.
    if (op === "file") {
      const cn = String(url.searchParams.get("cn") || ""), testId = String(url.searchParams.get("test") || "");
      if (!isCandidateNumber(cn) || (await chatAccess(db, user.id)).cns.indexOf(cn) === -1) return out({ ok: false, error: "NOT_YOURS" }, 403);
      const p = (await papersOf(env, [cn])).find((x) => x.testId === testId), file = p && (await paperFile(env, p.key));
      if (!file) return out({ ok: false, error: "NOT_FOUND" }, 404);
      return new Response(file.html, { headers: { "Content-Type": "text/html;charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
        "Content-Disposition": 'inline; filename="' + file.name + '"', "Content-Security-Policy": "sandbox allow-scripts allow-modals allow-downloads; frame-ancestors 'none'" } });
    }
    if (op === "devices") return out({ ok: true, devices: await askAccounts(env, { op: "devices", uid: user.id, h: await sha256Text(sessionToken(request)) }) });
    return out({ ok: false, error: "UNKNOWN" }, 404);
  }
  // Only this site's own pages may act for somebody.
  if (request.method !== "POST" || request.headers.get("Origin") !== url.origin || !/^application\/json/i.test(request.headers.get("Content-Type") || "")) return out({ ok: false, error: "NOT_ALLOWED" }, 403);

  if (op === "start") {
    const id = "w" + randomText(20), r = await askAccounts(env, { op: "start", id, next: NEXT_PAGES.includes(b.next) ? b.next : "/me" });
    return r.error ? out({ ok: false, error: r.error }, 503) : out({ ok: true, id, link: "https://t.me/" + BOT_USERNAME + "?start=" + id });
  }
  if (op === "enter") {
    const key = String(b.key || ""), code = String(b.code || "").replace(/\D/g, "");
    if (!/^[A-Za-z0-9]{32}$/.test(key) && code.length !== 8) return out({ ok: false, error: "WRONG" }, 400);
    const session = randomText(40), typed = !key;
    const r = await askAccounts(env, { op: "enter", h: await sha256Text(typed ? "code:" + code : key), typed, who: (await sha256Text(request.headers.get("CF-Connecting-IP") || "-")).slice(0, 16), session: await sha256Text(session), device: deviceName(request.headers.get("User-Agent") || "") });
    if (r.error) return out({ ok: false, error: r.error }, r.error === "TOO_MANY" ? 429 : 404);
    return out({ ok: true, next: r.next }, 200, cookie(session, SESSION_MS / 1000));
  }
  const user = await sessionUser(request, env);
  if (op === "out") {
    if (user) await askAccounts(env, b.all ? { op: "out", uid: user.id } : { op: "out", h: await sha256Text(sessionToken(request)) });
    return out({ ok: true }, 200, cookie("", 0));
  }
  if (!user) return out({ ok: false, error: "SIGN_IN" }, 401);
  // A signed-in person who registers on the website needs no second trip to the bot.
  if (op === "claim") {
    if (!LINK_TOKEN_RE.test(String(b.token || ""))) return out({ ok: false, error: "NOT_FOUND" }, 404);
    await purgeExpiredPending(db);
    const reg = (await readRegistrations(db)).find((r) => r && r.LinkToken === b.token);
    const done = reg && (await confirmFromChat(db, env.BOT_TOKEN, user.id, env, cnOf(reg)));
    return done ? out({ ok: true, cn: cnOf(done) }) : out({ ok: false, error: "NOT_FOUND" }, 404);
  }
  if (op === "remove") { await askAccounts(env, { op: "remove", uid: user.id }); return out({ ok: true }, 200, cookie("", 0)); }
  return out({ ok: false, error: "UNKNOWN" }, 404);
}

// ============================================================
// MARKING — /api/teacher/* (public/teacher.html)
// A teacher is an account the admin switched on. The page works like the Google Sheet: a
// line for every candidate, Writing and Speaking to type, the overall band by itself.
// A mark goes to Results and TestHistory at once, so the candidate sees it on the next look,
// and then to the sheet. "SiteMarks" remembers each mark until the sheet has it, so a sheet
// read a moment too early never takes a new mark away. After that whichever was typed last
// counts, here or in the sheet.
//   {"<cn>|<testId>": {Writing, Speaking, Overall, by: {Writing: name}, at: ms, sheet: ms}}
//   "<cn>|": Speaking marked before the candidate started a test.
// ============================================================
const SHEET_LAG_MS = 2 * 60 * 1000, SHEET_LOOK_MS = 3 * 60 * 1000, SITE_MARKS_KEEP_MS = 90 * 86400_000;
const markKey = (r) => String(r.CandidateNumber || "").trim() + "|" + String(r.TestID || "").trim();

async function withSiteMarks(db, rows) {
  const marks = (await db.get("SiteMarks", "json")) || {}, out = rows.slice();
  for (const k in marks) {
    const m = marks[k], [cn, testId] = k.split("|");
    if (!testId || (m.sheet && Date.now() - m.sheet > SHEET_LAG_MS)) continue;
    const mine = {};
    for (const f of ["Writing", "Speaking", "Overall"]) if (m[f] !== undefined) mine[f] = m[f];
    const i = out.findIndex((r) => markKey(r) === k);
    if (i >= 0) out[i] = Object.assign({}, out[i], mine);
    else out.push(Object.assign({ CandidateNumber: cn, Name: m.name || "", Listening: "-", Reading: "-", TestID: testId, Timestamp: new Date(m.at).toISOString() }, mine));
  }
  return out;
}

// The sheet as it is now, with everything newer from here on top. null: nothing was read.
async function pullSheet(env, db, ctx, path) {
  if (!gasUrl(env)) return null;
  const gas = await readResultsSheet(env, db, ctx, path);
  if (!gas.ok || !Array.isArray(gas.body) || !gas.body.length) return null;
  const list = await withLiveResults(db, gas.body);
  await db.put("Results", JSON.stringify(list));
  await recordHistory(db, list); // bands typed by teachers reach the history too
  return list;
}

// Somebody looks at a result that is not fully marked: see whether the sheet has the marks,
// at most once in a few minutes for everybody together. true: worth asking again in a moment.
async function lookForMarks(env, ctx, tests) {
  const open = tests.some((t) => t.state !== "taking" && (t.writing === "-" || t.speaking === "-") && Date.now() - Date.parse(t.at) < 60 * 86400_000);
  if (!open || !env.ROSTER || !gasUrl(env) || !ctx) return false;
  try {
    if (!(await askRoster(env, { op: "due", key: "sheet", value: SHEET_LOOK_MS }))) return false;
    ctx.waitUntil(pullSheet(env, env.MOCK_DB, ctx).catch((e) => console.error("Sheet not read", String(e))));
    return true;
  } catch (e) { return false; }
}

// Marks the sheet does not have yet. Each line is read again right before and after it is
// sent: when it changed on the way, it is sent once more, so the last mark is what stays.
async function pushMarks(env, only) {
  if (!gasUrl(env)) return 0;
  const db = env.MOCK_DB, all = (await db.get("SiteMarks", "json")) || {}, dir = await candidateDirectory(db), done = {};
  const todo = Object.keys(all).filter((k) => !k.endsWith("|") && !all[k].sheet && (!only || only.includes(k))).slice(0, 40);
  const send = async (k) => {
    for (let i = 0; i < 4; i++) {
      const m = ((await db.get("SiteMarks", "json")) || {})[k], [cn, testId] = k.split("|");
      if (!m || m.sheet || m.at === done[k]) return;
      const data = { CandidateNumber: cn, TestID: testId };
      if (m.name) data.Name = m.name;
      for (const f of ["Writing", "Speaking", "Overall"]) if (m[f] !== undefined) data[f] = m[f];
      const r = await gasCallWithRetry(env, { method: "UPSERT", sheet: "Results", body: { match: ["CandidateNumber", "TestID"], textColumns: RESULT_TEXT_COLUMNS, data: resultForSheet(data, (dir[cn] || {}).phone) } });
      if (!r || !r.ok) { delete done[k]; return; } // the hourly run tries again
      done[k] = m.at;
    }
  };
  for (let i = 0; i < todo.length; i += 4) await Promise.all(todo.slice(i, i + 4).map(send));
  if (!Object.keys(done).length) return 0;
  const now = (await db.get("SiteMarks", "json")) || {};
  for (const k in done) if (now[k] && now[k].at === done[k]) now[k].sheet = Date.now();
  for (const k in now) if (now[k].at < Date.now() - SITE_MARKS_KEEP_MS && (now[k].sheet || k.endsWith("|"))) delete now[k];
  await db.put("SiteMarks", JSON.stringify(now));
  return Object.keys(done).length;
}

async function isTeacher(env, user) { return user.teacher !== undefined ? user.teacher : askAccounts(env, { op: "teacher", uid: user.id }); }

async function accountsForAdmin(env) {
  const db = env.MOCK_DB, people = await askAccounts(env, { op: "people" }), idx = await tgAccessIndex(db), dir = await candidateDirectory(db), regs = await readRegistrations(db), by = {};
  const note = (chat, key, v) => { const e = (by[chat] = by[chat] || { names: [], phone: "", seat: "" }); if (key === "names") { if (v && !e.names.includes(v)) e.names.push(v); } else if (v) e[key] = v; };
  for (const cn in idx.byCn) for (const c of idx.byCn[cn]) note(c, "names", (dir[cn] || {}).name);
  for (const p in idx.byPhone) for (const c of idx.byPhone[p]) note(c, "phone", formatPhoneForSheet(p));
  for (const r of regs) for (const c of Array.isArray(r.TgChats) ? r.TgChats : []) { note(c, "names", String(r.Name || "")); note(c, "seat", plainLabel(r.Session)); }
  return people.map((p) => Object.assign({ names: [], phone: "", seat: "" }, by[p.id], p, by[p.id] ? { names: by[p.id].names.slice(-3) } : {}));
}

const dayInTashkent = (ms) => (ms ? new Date(ms + UZT_OFFSET_MS).toISOString().slice(0, 10) : "");

// Everybody there is to mark: the tests taken, and who is registered but has not started.
async function markingList(env) {
  const db = readTogether(env.MOCK_DB, ["Results", "TestHistory", "LiveResults", "TestAssignments", "TestCatalog", "Registrations", "CandidateLedger", "SiteMarks", "Settings"]);
  const dir = await candidateDirectory(db), marks = (await db.get("SiteMarks", "json")) || {}, regs = await readRegistrations(db), settings = await readSettings(db);
  const sessions = parseSessions(settings), seat = {}, started = new Set(), rows = [];
  for (const r of regs) seat[cnOf(r)] = r;
  const line = (e) => {
    const r = seat[e.cn], s = r && sessions.find((x) => x.label === plainLabel(r.Session || r.session)), m = marks[e.cn + "|" + e.testId], by = {};
    for (const f of ["Writing", "Speaking"]) if (m && m.by && m.by[f] && m[f] === e[f.toLowerCase()]) by[f.toLowerCase()] = m.by[f];
    return Object.assign(e, { by, name: (dir[e.cn] && dir[e.cn].name) || e.name || "", speakAt: r ? normalizeTimeLabel(r.SpeakingTime || r.speakingtime) : "", only: s && !s.speaking ? "lr" : "" });
  };
  for (const e of (await resultEntries(db)).slice(0, 1500)) {
    const early = marks[e.cn + "|"];
    if (early && !started.has(e.cn) && e.state === "taking" && e.speaking === "-") e.speaking = early.Speaking;
    started.add(e.cn);
    rows.push(line({ cn: e.cn, testId: e.testId, test: e.test, name: e.name, at: e.at ? new Date(e.at).toISOString() : "", day: dayInTashkent(e.at), state: e.state, listening: e.listening, reading: e.reading, writing: e.writing, speaking: e.speaking, overall: e.overall }));
  }
  const day = dayInTashkent(Date.parse(testAnchor(settings)) || 0);
  for (const r of regs) {
    const cn = cnOf(r);
    if (r.Confirmed !== true || !cn || started.has(cn)) continue;
    const early = marks[cn + "|"], e = line({ cn, testId: "", test: "", name: "", at: "", day, state: "waiting", listening: "-", reading: "-", writing: "-", speaking: early ? early.Speaking : "-", overall: "-" });
    if (early && early.by) e.by.speaking = early.by.Speaking;
    rows.push(e);
  }
  return { ok: true, rows, day, today: dayInTashkent(Date.now()) };
}

// marks: [{cn, testId, field: "writing" | "speaking", band: "6.5" | ""}]. Returns the lines as they are now.
async function saveMarks(env, ctx, who, list) {
  const db = env.MOCK_DB, dir = await candidateDirectory(db), entries = Object.fromEntries((await resultEntries(db)).map((e) => [e.cn + "|" + e.testId, e]));
  const marks = (await db.get("SiteMarks", "json")) || {}, refused = [], touched = {}, now = Date.now();
  for (const x of list) {
    const cn = String((x && x.cn) || "").trim(), testId = String((x && x.testId) || "").trim(), key = cn + "|" + testId, field = { writing: "Writing", speaking: "Speaking" }[x && x.field], band = cleanBandScore(x && x.band);
    const no = !field || band === null ? "BAND" : testId ? (entries[key] ? "" : "NOT_FOUND") : field !== "Speaking" ? "NOT_STARTED" : dir[cn] ? "" : "NOT_FOUND";
    if (no) { refused.push({ cn, testId, field: x && x.field, error: no }); continue; }
    const m = marks[key] || {};
    marks[key] = Object.assign({}, m, { [field]: band, at: now, sheet: 0, name: (dir[cn] && dir[cn].name) || (entries[key] && entries[key].name) || "", by: Object.assign({}, m.by, { [field]: band === "-" ? "" : who.name }) });
    touched[key] = Object.assign(touched[key] || {}, { [field]: band });
    if (!testId && band === "-") delete marks[key];
    // The mark given before the test began is this one now.
    if (testId && field === "Speaking") delete marks[cn + "|"];
  }
  const keys = Object.keys(touched);
  if (!keys.length) return { ok: !refused.length, refused, rows: [] };
  let results = (await db.get("Results", "json")) || [];
  if (!Array.isArray(results)) results = [];
  const rows = [], lines = [];
  for (const k of keys) {
    const e = entries[k];
    if (!e) { const [cn] = k.split("|"); rows.push({ cn, testId: "", speaking: touched[k].Speaking, overall: "-" }); continue; }
    for (const f in touched[k]) e[f.toLowerCase()] = touched[k][f];
    const overall = overallOf(e), i = results.findIndex((r) => markKey(r) === k), add = Object.assign({}, touched[k], { Overall: overall });
    marks[k].Overall = overall;
    if (i >= 0) results[i] = Object.assign({}, results[i], add);
    else results.push(Object.assign({ CandidateNumber: e.cn, Name: marks[k].name, Listening: e.listening, Reading: e.reading, TestID: e.testId, Timestamp: new Date(e.at || now).toISOString() }, add));
    lines.push(Object.assign({ CandidateNumber: e.cn, TestID: e.testId }, add));
    rows.push({ cn: e.cn, testId: e.testId, writing: e.writing, speaking: e.speaking, overall });
  }
  await db.put("SiteMarks", JSON.stringify(marks));
  if (lines.length) {
    await db.put("Results", JSON.stringify(results));
    await recordHistory(db, lines);
    ctx.waitUntil(pushMarks(env, keys).catch((e) => console.error("Marks not in the sheet yet", String(e))));
  }
  return { ok: true, refused, rows };
}

async function handleTeacherApi(request, env, url, subPath, body, ctx) {
  const op = subPath.slice("/teacher/".length), out = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  if (!env.MOCK_DB || !env.ACCOUNTS) return out({ ok: false, error: "NOT_READY" }, 503);
  // Asked again on every call: a teacher who was switched off is out at once.
  const admin = isAdminRequest(request), user = await sessionUser(request, env);
  if (!admin && !user) return out({ ok: false, error: "SIGN_IN" }, 401);
  if (!admin && !(await isTeacher(env, user))) return out({ ok: false, error: "NOT_A_TEACHER" }, 403);
  const who = user || { id: 0, name: "Test centre" };

  if (request.method === "GET") {
    if (op === "list") {
      const list = await markingList(env);
      return out(Object.assign(list, { me: who.name, checking: await lookForMarks(env, ctx, list.rows) }));
    }
    if (op === "paper") return handlePaper(env, url, out);
    return out({ ok: false, error: "UNKNOWN" }, 404);
  }
  if (request.method !== "POST" || request.headers.get("Origin") !== url.origin || !/^application\/json/i.test(request.headers.get("Content-Type") || "")) return out({ ok: false, error: "NOT_ALLOWED" }, 403);
  if (op === "mark") {
    const list = body && Array.isArray(body.marks) ? body.marks.slice(0, 200) : [];
    return list.length ? out(await saveMarks(env, ctx, who, list)) : out({ ok: false, error: "BAD_REQUEST" }, 400);
  }
  return out({ ok: false, error: "UNKNOWN" }, 404);
}

// What the candidate wrote. A hand-in from before RESULT FILES is still in Drive only.
async function handlePaper(env, url, out) {
  const db = env.MOCK_DB, cn = String(url.searchParams.get("cn") || ""), testId = String(url.searchParams.get("test") || "");
  if (!isCandidateNumber(cn)) return out({ ok: false, error: "BAD_REQUEST" }, 400);
  const mine = (await resultEntries(db)).filter((e) => e.cn === cn), e = mine.find((x) => x.testId === testId);
  if (!e) return out({ ok: false, error: "NOT_FOUND" }, 404);
  const own = (await papersOf(env, [cn])).find((p) => p.testId === testId), file = own && (await paperFile(env, own.key));
  if (file) return out({ ok: true, html: file.html });
  const cache = (await db.get("doc:" + cn, "json")) || {};
  let html = mine.length === 1 && cache.html ? await db.get("dochtml:" + cn) : null;
  if (!html) {
    const file = await latestDriveFile(env, cn, mine.length > 1 ? e.at : 0);
    if (file === undefined) return out({ ok: false, error: "NO_ANSWER" }, 502);
    if (file === null) return out({ ok: false, error: "NOT_YET" }, 404);
    const data = await driveHtml(env, file.id);
    if (!data) return out({ ok: false, error: "NO_ANSWER" }, 502);
    html = data.html;
  }
  return out({ ok: true, html });
}
