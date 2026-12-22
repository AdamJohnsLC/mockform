// Cloudflare Worker — Google Apps Script proxy + static assets

// Replace this URL once you deploy your Google Apps Script!
const APP_SCRIPT_URL="https://script.google.com/macros/s/AKfycbxRzENke9rtXj2GPdZU7ztYEUlim3f8n0SB_7Nas1rJ4GVOwb-y-eq_Sko28OI2kc-v/exec";

// Routes sent INSIDE the JSON payload the Worker forwards to the Google Apps
// Script backend. They are API endpoints on that script, not pages of this app,
// so they are built from parts and never read as site navigation.
const GAS_ROUTE_CLEAR = "/" + "clear";

const ALLOWED_PATH =
  /^(\/?|\/search|\/change-speaking-slot|\/telegram-status|\/results\/submit|\/tests\/key|\/tests\/assign|\/history|\/Slot\/[^/?]+|\/Phone\/[^/?]+|\/Key\/[^/?]+|\/admin\/.+)(\?.*)?$/;

// The admin password hash lives in a Worker secret (ADMIN_PASSWORD_HASH), never
// in source: the old hard-coded hash was readable from the live site, and the
// hash itself is what the admin console sends. Without the secret, admin access
// is refused rather than falling back to a known value.
function isAdminRequest(request, env) {
  const expected = String((env && env.ADMIN_PASSWORD_HASH) || "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expected)) return false;
  const provided = String(request.headers.get("x-admin-hash") || "").trim().toLowerCase();
  if (provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ provided.charCodeAt(i);
  return diff === 0;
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
  "data", "PhoneText", "PendingSince", "LinkToken", "speakingtime", "maintime",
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
  wrapped.MOCK_DB = new Proxy(raw, {
    get(target, prop) {
      if (prop === "put") {
        return async function (key, value, opts) {
          const res = await target.put(key, value, opts);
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

    // CORS preflight
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
          "Access-Control-Allow-Headers":
            "Content-Type, X-Admin-Hash, X-Candidate-Name, Authorization",
        },
      });
    }

    // Telegram bot webhook
    if (url.pathname === "/bot" || url.pathname === "//bot" || url.pathname.endsWith("/bot")) {
      // With TELEGRAM_WEBHOOK_SECRET set (and the same value given to
      // setWebhook as secret_token), only Telegram itself can post updates.
      // Without it anyone could post a fake update "from" the admin chat.
      const hookSecret = env.TELEGRAM_WEBHOOK_SECRET;
      if (hookSecret && request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== hookSecret) {
        return new Response("Forbidden", { status: 403 });
      }
      if (request.method === "POST") {
        try {
          // WE MUST READ THE MESSAGE FIRST before telling Telegram "OK", otherwise it gets deleted!
          const update = await request.json();
          // Now safely pass it to the background task
          ctx.waitUntil(handleBotAsync(update, env));
        } catch (e) {}
      }
      // Instantly tell Telegram "OK" so it never loops again!
      return new Response("OK", { status: 200 }); 
    }

    // Route /api/* to handler
    if (url.pathname.startsWith("/api")) {
      return handleApi(request, env, url, ctx);
    }

    // The admin console lives on the hash route; a typed /admin goes there.
    if (url.pathname === "/admin" || url.pathname === "/admin/") {
      return Response.redirect(url.origin + "/#/admin", 302);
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
  // public. Phone-scoped lookups under /search stay open (the phone is the
  // credential the candidate supplies to reach their own record) — but only
  // when a phone filter is actually present, otherwise /search would dump
  // the whole roster.
  const isPrivateRead =
    request.method === "GET" &&
    (qsParams.sheet === "Registrations" || qsParams.sheet === "Results") &&
    (subPath !== "/search" || !(qsParams.Phone || qsParams.phone));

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

  // POST /tests/key — answer key for one module of a platform test, handed to the
  // test page only when the student submits (the page itself never contains it).
  // Keys live in KV under "testkey:<testId>" and are uploaded by the teacher with
  // scripts/upload-test-keys.mjs; they are never part of the public site.
  if (subPath === "/tests/key" && request.method === "POST") {
    return handleTestKey(env, parsedBody);
  }

  // POST /tests/assign — which platform test this candidate sits next: never one
  // they have already taken while unseen tests remain (see CANDIDATE HISTORY).
  if (subPath === "/tests/assign" && request.method === "POST") {
    return handleTestAssign(env, parsedBody);
  }

  // GET /history?cn=...&phone=... — a candidate's own result history across all
  // their candidate numbers. Number and phone must belong to the same person,
  // the same proof the Telegram bot asks for before it releases results.
  if (subPath === "/history" && request.method === "GET") {
    return handleCandidateHistory(env, qsParams);
  }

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
    const linked = tgChatsForPhone(users, row.Phone || row.phone).length > 0;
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

async function handleTestKey(env, body) {
  const b = body || {};
  const testId = String(b.testId || "").trim();
  const module = String(b.module || "").trim();
  if (!/^[\w-]{1,80}$/.test(testId) || !["listening", "reading"].includes(module)) {
    return jsonResp({ ok: false, error: "BAD_REQUEST" }, 400);
  }
  const keys = await env.MOCK_DB.get("testkey:" + testId, "json");
  if (!keys || !keys[module]) return jsonResp({ ok: false, error: "KEY_NOT_FOUND" }, 404);
  // A page built from other content than the key was made for must not be marked with it.
  const want = keys.contentHashes && keys.contentHashes[module];
  if (want && b.contentHash && String(b.contentHash) !== want) {
    return jsonResp({ ok: false, error: "CONTENT_MISMATCH" }, 409);
  }
  return jsonResp({ ok: true, key: keys[module] }, 200);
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
    for (const f of ["Name", "Listening", "Reading", "Writing", "Speaking", "Overall", "Timestamp", "AttemptID"]) {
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
  const t = Date.parse(String((r && r.Timestamp) || ""));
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

async function handleTestAssign(env, body) {
  const db = env.MOCK_DB;
  const b = body || {};
  const cn = String(b.candidateNumber || b.CandidateNumber || "").trim();
  if (!isCandidateNumber(cn)) return jsonResp({ ok: false, error: "INVALID_CANDIDATE_NUMBER" }, 400);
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
    a.cn === cn && now - Number(a.at) < ASSIGNMENT_REUSE_MS && titles[a.testId] &&
    !rows.some((r) => String(r.CandidateNumber).trim() === cn && String(r.TestID) === a.testId));
  if (open) {
    return jsonResp({ ok: true, testId: open.testId, title: titles[open.testId], reused: true, known: !!dir[cn] }, 200);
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
  }, 200);
}

const SCORE_FIELDS = ["Listening", "Reading", "Writing", "Speaking", "Overall"];

function scoreNum(v) {
  const n = Number(String(v == null ? "" : v).replace(",", ".").replace(/^below\s+/i, ""));
  return Number.isFinite(n) && n > 0 && n <= 9 ? n : null;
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

async function handleCandidateHistory(env, qs) {
  const db = env.MOCK_DB;
  const cn = String((qs && qs.cn) || "").trim();
  const phone = normPhone9(qs && (qs.phone || qs.Phone));
  if (!isCandidateNumber(cn) || phone.length !== 9) {
    return jsonResp({ ok: false, error: "candidate number and phone required" }, 400);
  }
  const dir = await candidateDirectory(db);
  if (!dir[cn] || dir[cn].phone !== phone) return jsonResp({ ok: false, error: "NOT_FOUND" }, 404);
  const cns = new Set(cnsOfPerson(dir, "p:" + phone, cn));
  const catalog = await loadCatalog(db);
  const titles = Object.fromEntries(catalog.map((t) => [String(t.id), String(t.title || t.id)]));
  const rows = (await allResultRows(db))
    .filter((r) => cns.has(String(r.CandidateNumber || "").trim()))
    .sort((a, b) => rowTime(a) - rowTime(b));
  const taken = new Set(rows.map((r) => String(r.TestID || "")).filter((id) => titles[id]));
  return jsonResp({
    ok: true,
    name: dir[cn].name,
    results: rows.map((r) => publicRow(r, titles)),
    stats: historyStats(rows),
    testsLeft: catalog.filter((t) => !taken.has(String(t.id))).length,
  }, 200);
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

async function handleResultSubmit(env, body, ctx) {
  const db = env.MOCK_DB;
  const b = body && body.data && typeof body.data === "object" ? body.data : (body || {});
  const cn = String(b.CandidateNumber || b.candidateNumber || "").trim();
  if (!isCandidateNumber(cn)) {
    return jsonResp({ ok: false, error: "INVALID_CANDIDATE_NUMBER" }, 400);
  }
  const listening = cleanBandScore(b.Listening);
  const reading = cleanBandScore(b.Reading);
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

  let resultsList = (await db.get("Results", "json")) || [];
  if (!Array.isArray(resultsList)) resultsList = [];
  const idx = resultsList.findIndex((r) =>
    String(r.CandidateNumber || "").trim() === cn && String(r.TestID || "") === testId);
  if (idx >= 0) resultsList[idx] = Object.assign({}, resultsList[idx], record);
  else resultsList.push(record);
  await db.put("Results", JSON.stringify(resultsList));
  await recordHistory(db, [idx >= 0 ? resultsList[idx] : record]);

  // Update-or-insert one row in the Results sheet; Writing/Speaking/Overall that
  // teachers typed are never touched.
  const sync = gasCallWithRetry(env, {
    method: "UPSERT",
    sheet: "Results",
    body: { match: ["CandidateNumber", "TestID"], textColumns: ["CandidateNumber"], data: record },
  });
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(sync);
  else await sync;

  return jsonResp({ ok: true, verified: !!known, updated: idx >= 0 }, 200);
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
    return !Number.isFinite(ts) ? true : ts >= cutoff;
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
        const searchPhone = qsParams.Phone || qsParams.phone;
        const cleanSearchPhone = searchPhone ? String(searchPhone).replace(/\D/g, "").slice(-9) : null;
        const filtered = rows.map(correctRegistration).map(withoutLinkToken).filter((r) => {
          if (cleanSearchPhone) {
            const rPhone = String(r.Phone || r.phone || "").replace(/\D/g, "").slice(-9);
            if (rPhone !== cleanSearchPhone) return false;
          }
          for (const key in qsParams) {
            if (key === "sheet" || key === "Phone" || key === "phone") continue;
            if (String(r[key]) !== String(qsParams[key])) return false;
          }
          return true;
        });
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
      if (cleanPhone && cleanName) {
        existingRow = rows.find((r) => {
          const rp = String(r.Phone || r.phone || "").replace(/\D/g, "").slice(-9);
          const rn = String(r.Name || r.name || "").trim().toLowerCase();
          return rp === cleanPhone && rn === cleanName;
        }) || null;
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

      let updated = false;
      let candidateNumber;
      if (existingRow) {
        updated = true;
        candidateNumber = existingRow.CandidateNumber || existingRow.candidatenumber || generateUniqueCandidateNumber(rows, usedNumbers);
        ["Session", "SpeakingTime", "MainTime", "ExamType", "Phone", "School", "Instructions", "RegistrationMode"].forEach((k) => {
          if (payload[k] !== undefined) existingRow[k] = payload[k];
        });
        // Keep the lowercase mirrors some paths rely on in sync.
        if (payload.SpeakingTime !== undefined) existingRow.speakingtime = payload.SpeakingTime;
        if (payload.MainTime !== undefined) existingRow.maintime = payload.MainTime;
        existingRow.Timestamp = payload.Timestamp || new Date().toISOString();
        existingRow.Confirmed = false; // slots changed → confirm in the bot again
        existingRow.PendingSince = new Date().toISOString(); // server clock: the hold starts now
        existingRow.CandidateNumber = candidateNumber;
        if (!existingRow.LinkToken) existingRow.LinkToken = newLinkToken();
      } else {
        candidateNumber = generateUniqueCandidateNumber(rows, usedNumbers);
        payload.CandidateNumber = candidateNumber;
        payload.Confirmed = false; // registration completes only after the bot link
        payload.PendingSince = new Date().toISOString(); // server clock: the hold starts now
        payload.LinkToken = newLinkToken();
        rows.push(payload);
      }
      rows = rows.map(correctRegistration);
      await db.put("Registrations", JSON.stringify(rows));
      bgSync(); // background sync to Google Sheets

      // Race guard: if two requests claimed the last seat at the same moment,
      // the later one loses it and is told the slot is full.
      try {
        if (payload.SpeakingTime) {
          const dropped = await releaseOverbookedSlot(db, candidateNumber);
          if (dropped) {
            return new Response(JSON.stringify({ error: "SPEAKING_SLOT_FULL" }), {
              status: 409,
              headers: corsHeaders,
            });
          }
        }
      } catch (e) {
        console.warn("Slot convergence check skipped:", e);
      }

      // --- NEW: Registration Notification for already-linked Telegram users (using normalized last 9 digits) ---
      if (token && phone) {
        try {
          const users = await db.get("TelegramUsers", "json") || {};
          const cleanPhone = phone.replace(/\D/g, "").slice(-9);
          const cid = tgFirstChat(users, cleanPhone);
          if (cid) {
            let settings = await db.get("Settings", "json") || {};
            let testDateStr = "";
            if (settings.test_date) {
              var d = new Date(settings.test_date);
              var dUZT = new Date(d.getTime() + UZT_OFFSET_MS);
              testDateStr = dUZT.getDate() + " " + MONTHS[dUZT.getMonth()] + " " + dUZT.getFullYear();
            }
            const botTexts = await loadBotTexts(db);
            let msg = formatStudentNotification(
              payload.Name,
              payload.Session,
              payload.ExamType,
              payload.SpeakingTime,
              payload.MainTime,
              testDateStr,
              payload.School,
              botTexts.bot_text_registration_success_prefix,
              false,
              payload.CandidateNumber,
              botTexts,
              buildRegularCtx(settings)
            );
            await sendTelegram(token, "sendMessage", { chat_id: cid, text: msg, parse_mode: "HTML", disable_web_page_preview: true });
          }
        } catch (e) {}
      }
      // ----------------------------------------------------------------------

      return new Response(
        JSON.stringify({
          created: updated ? 0 : 1,
          updated: updated ? 1 : 0,
          candidateNumber: candidateNumber,
          linkToken: (existingRow ? existingRow.LinkToken : payload.LinkToken) || "",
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
    // name on the row (a guessed phone number alone must not cancel a seat).
    if (method === "DELETE" && subPath.startsWith("/Phone/")) {
      const parts = subPath.split("/").filter(Boolean);
      if (parts.length === 2) {
        const phoneToDel = decodeURIComponent(parts[1]);
        const cleanPhoneToDel = phoneToDel.replace(/\D/g, "").slice(-9);

        const isAdmin = isAdminRequest(request, env);
        if (!isAdmin) {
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

        // --- NEW: Send Cancellation Notification ---
        if (token) {
          try {
            const users = await db.get("TelegramUsers", "json") || {};
            const cid = tgFirstChat(users, cleanPhoneToDel);
            if (cid) {
              const cancelTexts = await loadBotTexts(db);
              await sendTelegram(token, "sendMessage", {
                chat_id: cid,
                text: cancelTexts.bot_text_cancellation,
                parse_mode: "HTML"
              });
            }
          } catch (e) {}
        }

        const claimedNameForDel = String(request.headers.get("x-candidate-name") || "").trim().toLowerCase();
        rows = rows.map(correctRegistration).filter((r) => {
          const rp = String(r.Phone || r.phone || "").replace(/\D/g, "").slice(-9);
          if (rp !== cleanPhoneToDel) return true;
          // Shared phone: remove only the named candidate; admin without a name
          // clears every registration on that phone.
          if (isAdmin && !claimedNameForDel) return false;
          const nm = String(r.Name || r.name || "").trim().toLowerCase();
          return claimedNameForDel ? nm !== claimedNameForDel : false;
        });
        await db.put("Registrations", JSON.stringify(rows));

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
        if (!isAdmin) {
          if (!reqName) {
            return new Response(
              JSON.stringify({ error: "Unauthorized: candidate name required" }),
              { status: 403, headers: corsHeaders },
            );
          }
          const owns = rows.some((r) => {
            const rp = String(r.Phone || r.phone || "").replace(/\D/g, "").slice(-9);
            const nm = String(r.Name || r.name || "").trim().toLowerCase();
            return rp === cleanPhoneToUpdate && nm === reqName;
          });
          if (!owns) {
            return new Response(
              JSON.stringify({ error: "Unauthorized: name does not match this registration" }),
              { status: 403, headers: corsHeaders },
            );
          }
          // Identity and confirmation stay server-controlled: a candidate cannot
          // rename, move the row to another phone, claim another candidate
          // number or confirm themselves.
          for (const protectedKey of [
            "Name", "name", "Phone", "phone",
            "CandidateNumber", "candidatenumber",
            "Confirmed", "confirmed", "LinkToken",
          ]) {
            delete payload[protectedKey];
          }
        }
        const reqCn = isAdmin
          ? String(payload.CandidateNumber || payload.candidatenumber || "").trim()
          : "";
        let updated = 0;
        rows = rows.map((r) => {
          const rp = String(r.Phone || r.phone || "").replace(/\D/g, "").slice(-9);
          if (rp === cleanPhoneToUpdate) {
            const rowCn = String(r.CandidateNumber || r.candidatenumber || "").trim();
            const rowName = String(r.Name || r.name || "").trim().toLowerCase();
            const targeted = reqName ? rowName === reqName : reqCn ? rowCn === reqCn : isAdmin;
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
            return merged;
          }
          return correctRegistration(r);
        });
        if (updated > 0) {
          await db.put("Registrations", JSON.stringify(rows));
          bgSync();

          // --- NEW: Send Update Notification ---
          if (token) {
            try {
              const users = await db.get("TelegramUsers", "json") || {};
              const cid = tgFirstChat(users, cleanPhoneToUpdate);
              if (cid) {
                const fullReg = rows.find(r => {
                  const rp = String(r.Phone || r.phone || "").replace(/\D/g, "").slice(-9);
                  return rp === cleanPhoneToUpdate;
                });
                let settings = await db.get("Settings", "json") || {};
                let testDateStr = "";
                if (settings.test_date) {
                  var d = new Date(settings.test_date);
                  var dUZT = new Date(d.getTime() + UZT_OFFSET_MS);
                  testDateStr = dUZT.getDate() + " " + MONTHS[dUZT.getMonth()] + " " + dUZT.getFullYear();
                }
                const botTexts = await loadBotTexts(db);
                let msg = formatStudentNotification(
                  fullReg.Name || fullReg.name,
                  fullReg.Session || fullReg.session,
                  fullReg.ExamType || fullReg.examtype,
                  fullReg.SpeakingTime || fullReg.speakingtime,
                  fullReg.MainTime || fullReg.maintime,
                  testDateStr,
                  fullReg.School || fullReg.school,
                  botTexts.bot_text_registration_updated_prefix,
                  false,
                  fullReg.CandidateNumber || fullReg.candidatenumber,
                  botTexts,
                  buildRegularCtx(settings)
                );
                await sendTelegram(token, "sendMessage", { chat_id: cid, text: msg, parse_mode: "HTML", disable_web_page_preview: true });
              }
            } catch (e) {}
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
          const gas = await gasCall(env, { method: "GET", sheet: "Results", path: subPath });
          if (gas.ok) {
            const freshData = gas.body;
            if (Array.isArray(freshData) && freshData.length > 0) {
              resultsList = freshData;
              await db.put("Results", JSON.stringify(resultsList));
              // Teacher-typed Writing/Speaking/Overall reach the history too.
              await recordHistory(db, freshData);
            }
          }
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
                body: { match: ["CandidateNumber", "TestID"], textColumns: ["CandidateNumber"], data: record },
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
  const prevAnchor = sheet === "Settings" ? testAnchor(dataObj) : "";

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

  // WRITE STATE BACK TO EDGE
  await db.put(sheet, JSON.stringify(dataObj));
  return new Response(JSON.stringify({ updated: 1, deleted: 1, clearedOldTest }), {
    status: 200,
    headers: corsHeaders,
  });
}

// ============================================================
// TELEGRAM BOT
// ============================================================

const ADMIN_TELEGRAM_ID = 85075658;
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
  if (!token || !db) return;

  try {
    var message = update.message;
    if (!message) return;

    var chatId = message.chat.id;
    var userId = message.from ? message.from.id : 0;
    var text = (message.text || "").trim();

    // Privacy gate: a pending result request owns the next phone-like reply.
    if (await handlePendingVerification(db, token, chatId, env, text)) return;

    if (text.startsWith("/start")) {
      var payload = text.length > 7 ? text.slice(7).trim() : "";
      if (payload && LINK_TOKEN_RE.test(payload)) {
        await botDeepLinkToken(db, token, chatId, payload);
      } else if (payload && isCandidateNumber(payload)) {
        // Deep link from a specific candidate's success page: confirms exactly
        // that candidate (two people can share one phone number).
        await botDeepLinkCandidate(db, token, chatId, payload);
      } else if (payload) {
        await botDeepLink(db, token, chatId, payload);
      } else {
        await botWelcome(db, token, chatId);
      }
    }
    // Ignore invisible emoji characters
    else if (text === "/status" || text.includes("My Status")) {
      await botStatus(db, token, chatId);
    }
    else if (text === "/candidate" || text.includes("Candidate Number")) {
      await botCandidateNumber(db, token, chatId);
    }
    else if (isCandidateNumber(text) || (text.toLowerCase().startsWith("/results") && text.length > 8)) {
      var candidateNum = text.replace(/\D/g, "");
      if (isCandidateNumber(candidateNum)) {
        await botRequestResultByCandidate(db, token, chatId, env, candidateNum);
      } else {
        await botResults(db, token, chatId, env);
      }
    }
    else if (text === "/results" || text.includes("My Results") || text.includes("Get Results")) {
      await botResults(db, token, chatId, env);
    }
    else if (text === "/location" || text.includes("Location")) {
      await botLocation(db, token, chatId);
    }
    else if (text === "/rules" || text.includes("Test Rules")) {
      await botRules(db, token, chatId);
    }
    else if (text === "/help" || text.includes("Help")) {
      await botHelp(db, token, chatId);
    }
    // Hidden Admin Commands (Type these manually to use them!)
    else if (text === "/send_now" && userId === ADMIN_TELEGRAM_ID) {
      await botSendNow(db, token, chatId);
    } 
    else if (text === "/stats" && userId === ADMIN_TELEGRAM_ID) {
      await botStats(db, token, chatId);
    } 
    else if ((text === "/send_now" || text === "/stats") && userId !== ADMIN_TELEGRAM_ID) {
      await sendTelegram(token, "sendMessage", { chat_id: chatId, text: "⛔ This command is for admins only." });
    } 
    else {
      await sendTelegram(token, "sendMessage", {
        chat_id: chatId,
        text: "I don't understand that command.\nPlease use the menu buttons below.",
        reply_markup: getReplyKeyboard()
      });
    }
  } catch (err) {
    // Fails quietly in the background
  }
}

// --- NEW HELPER: Generates the persistent Reply Keyboard ---
function getReplyKeyboard() {
  return { 
    keyboard: [
      [{ text: "📋 My Status" }, { text: "🆔 Candidate Number" }],
      [{ text: "📊 My Results" }, { text: "📍 Location" }],
      [{ text: "⚠️ Test Rules" }, { text: "❓ Help" }]
    ],
    resize_keyboard: true, 
    is_persistent: true 
  };
}

// /start (no payload) — welcome message
async function botWelcome(db, token, chatId) {
  var texts = await loadBotTexts(db);
  await sendTelegram(token, "sendMessage", {
    chat_id: chatId,
    text: texts.bot_text_welcome,
    parse_mode: "HTML",
    reply_markup: getReplyKeyboard(chatId)
  });
}

// /help
async function botHelp(db, token, chatId) {
  var texts = await loadBotTexts(db);
  await sendTelegram(token, "sendMessage", {
    chat_id: chatId,
    text: texts.bot_text_help,
    reply_markup: getReplyKeyboard(chatId)
  });
}

// /start <phone> — deep link from registration success page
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

function tgPhonesForChat(users, chatId) {
  var out = [];
  if (!users || typeof users !== "object") return out;
  Object.keys(users).forEach(function (k) {
    if (tgChatsForPhone(users, k).indexOf(chatId) !== -1) out.push(k);
  });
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

// Single-chat helper for per-candidate messages (both people on one handset
// share the chat, so the first link is enough).
function tgFirstChat(users, phone) {
  var chats = tgChatsForPhone(users, phone);
  return chats.length ? chats[0] : "";
}

// Mark a registration confirmed (bot link followed). Returns the rows changed.
async function confirmRegistration(db, filterFn) {
  var regs = await db.get("Registrations", "json");
  if (!Array.isArray(regs)) return 0;
  var changed = 0;
  for (var i = 0; i < regs.length; i++) {
    if (filterFn(regs[i])) {
      regs[i].Confirmed = true;
      changed++;
    }
  }
  if (changed) {
    await db.put("Registrations", JSON.stringify(regs.map(correctRegistration)));
  }
  return changed;
}

async function botDeepLink(db, token, chatId, phone) {
  var normalized = phone.replace(/\D/g, "").slice(-9);
  if (!normalized || normalized.length < 9) {
    await sendTelegram(token, "sendMessage", {
      chat_id: chatId,
      text: "❌ Invalid link. Please use the link from your registration success page.",
      reply_markup: getReplyKeyboard()
    });
    return;
  }

  // A hold that expired is not a registration; the candidate must register again.
  await purgeExpiredPending(db);

  // Look up all registrations by phone
  var regs = await db.get("Registrations", "json");
  if (!Array.isArray(regs)) regs = [];
  regs = regs.map(correctRegistration);

  // Phone-number links are guessable, so they only complete OLD pending
  // registrations made before private link codes existed. They can never take
  // over a confirmed registration (that would expose its results).
  var matchedRegs = [];
  for (var i = 0; i < regs.length; i++) {
    var rp = String(regs[i].Phone || regs[i].phone || "").replace(/\D/g, "").slice(-9);
    if (rp === normalized && regs[i].Confirmed !== true && !regs[i].LinkToken) {
      matchedRegs.push(regs[i]);
    }
  }

  if (matchedRegs.length === 0) {
    await sendTelegram(token, "sendMessage", {
      chat_id: chatId,
      text:
        "❌ This link does not work any more.\n\n" +
        "Open the mock test website and press the Telegram button on your registration page. " +
        "If you have not registered yet, register first.",
      reply_markup: getReplyKeyboard()
    });
    return;
  }

  // Save phone → chatId mapping (a phone can serve more than one candidate,
  // so this appends to a list rather than overwriting a single chat).
  var users = await db.get("TelegramUsers", "json");
  if (!users || typeof users !== "object" || Array.isArray(users)) users = {};
  tgLinkPhone(users, normalized, chatId);
  await db.put("TelegramUsers", JSON.stringify(users));

  // Following the link is what completes a registration.
  await confirmRegistration(db, function (r) {
    return normPhone9(r.Phone || r.phone) === normalized && r.Confirmed !== true && !r.LinkToken;
  });

  var settings = await db.get("Settings", "json") || {};
  var testDateStr = "";
  if (settings.test_date) {
    var d = new Date(settings.test_date);
    var dUZT = new Date(d.getTime() + UZT_OFFSET_MS);
    testDateStr = dUZT.getDate() + " " + MONTHS[dUZT.getMonth()] + " " + dUZT.getFullYear();
  }

  var botTexts = await loadBotTexts(db);
  // Build confirmation message
  var msg = "✅ <b>Successfully linked!</b>\n\n";
  if (matchedRegs.length === 1) {
    var reg = matchedRegs[0];
    var name = reg.Name || reg.name || "Student";
    msg += "Hi " + escHtml(name) + "! 👋\n\nYour registration details:";
    var session = String(reg.Session || reg.session || "").replace(/ \(est\.\)$/, "");
    var examType = reg.ExamType || reg.examtype || "";
    var speakTime = String(reg.SpeakingTime || "").replace(/ \(est\.\)$/, "");
    var mainTime = String(reg.MainTime || "").replace(/ \(est\.\)$/, "");

    msg = formatStudentNotification(
      name,
      session,
      examType,
      speakTime,
      mainTime,
      testDateStr,
      reg.School || reg.school || "",
      msg,
      false,
      reg.CandidateNumber || reg.candidatenumber,
      botTexts,
      buildRegularCtx(settings)
    );
  } else {
    msg += "We found <b>" + matchedRegs.length + "</b> registrations linked to this phone number:\n\n";
    for (var k = 0; k < matchedRegs.length; k++) {
      var reg = matchedRegs[k];
      var name = reg.Name || reg.name || "Student";
      var session = String(reg.Session || reg.session || "").replace(/ \(est\.\)$/, "");
      var examType = reg.ExamType || reg.examtype || "";
      var speakTime = String(reg.SpeakingTime || "").replace(/ \(est\.\)$/, "");
      var mainTime = String(reg.MainTime || "").replace(/ \(est\.\)$/, "");

      msg += "👤 <b>Student #" + (k + 1) + ": " + escHtml(name) + "</b>\n" +
        formatStudentNotification(
          name,
          session,
          examType,
          speakTime,
          mainTime,
          testDateStr,
          reg.School || reg.school || "",
          "",
          false,
          reg.CandidateNumber || reg.candidatenumber,
          botTexts,
          buildRegularCtx(settings)
        ) + "\n\n";
    }
  }

  await sendTelegram(token, "sendMessage", {
    chat_id: chatId,
    text: msg.trim(),
    parse_mode: "HTML",
    reply_markup: getReplyKeyboard()
  });
}

// /start <candidateNumber> — deep link from one candidate's success page.
// Confirms only that candidate, so a shared phone still links both people.
// Private link code from the registration page: the only way to link a chat to
// a registration that is already confirmed (e.g. a new phone or Telegram account).
async function botDeepLinkToken(db, token, chatId, linkToken) {
  await purgeExpiredPending(db);
  var regs = (await db.get("Registrations", "json")) || [];
  if (!Array.isArray(regs)) regs = [];
  var reg = regs.find(function (r) { return r && r.LinkToken === linkToken; });
  if (!reg) {
    await sendTelegram(token, "sendMessage", {
      chat_id: chatId,
      text: "❌ This registration link has expired. Please register again on the mock test website.",
      reply_markup: getReplyKeyboard()
    });
    return;
  }
  var cn = String(reg.CandidateNumber || reg.candidatenumber || "").trim();
  await botDeepLinkCandidate(db, token, chatId, cn, true);
}

async function botDeepLinkCandidate(db, token, chatId, cn, trusted) {
  var regs = await db.get("Registrations", "json");
  if (!Array.isArray(regs)) regs = [];
  regs = regs.map(correctRegistration);
  var reg = null;
  for (var i = 0; i < regs.length; i++) {
    if (String(regs[i].CandidateNumber || regs[i].candidatenumber || "").trim() === cn) { reg = regs[i]; break; }
  }
  // Candidate numbers can be guessed too: without the private code they only
  // complete old pending registrations, never take over a confirmed one.
  if (reg && !trusted && (reg.Confirmed === true || reg.LinkToken)) reg = null;
  if (!reg) {
    await sendTelegram(token, "sendMessage", {
      chat_id: chatId,
      text: "❌ No registration found for this link. Register on the website first, then use the Telegram button on your confirmation page.",
      reply_markup: getReplyKeyboard()
    });
    return;
  }

  var phone = normPhone9(reg.Phone || reg.phone);
  var users = await db.get("TelegramUsers", "json");
  if (!users || typeof users !== "object" || Array.isArray(users)) users = {};
  tgLinkPhone(users, phone, chatId);
  await db.put("TelegramUsers", JSON.stringify(users));
  await confirmRegistration(db, function (r) {
    return String(r.CandidateNumber || r.candidatenumber || "").trim() === cn;
  });

  var settings = (await db.get("Settings", "json")) || {};
  var testDateStr = "";
  if (settings.test_date) {
    var d = new Date(settings.test_date);
    var dUZT = new Date(d.getTime() + UZT_OFFSET_MS);
    testDateStr = dUZT.getDate() + " " + MONTHS[dUZT.getMonth()] + " " + dUZT.getFullYear();
  }
  var botTexts = await loadBotTexts(db);
  var msg = "✅ <b>Registration confirmed!</b>\n\n" +
    formatStudentNotification(
      reg.Name || reg.name,
      reg.Session,
      reg.ExamType,
      reg.SpeakingTime,
      reg.MainTime,
      testDateStr,
      reg.School,
      botTexts.bot_text_registration_success_prefix,
      false,
      cn,
      botTexts,
      buildRegularCtx(settings)
    );
  await sendTelegram(token, "sendMessage", {
    chat_id: chatId,
    text: msg,
    parse_mode: "HTML",
    reply_markup: getReplyKeyboard(),
  });
}

// /status — show current registration details
async function botStatus(db, token, chatId) {
  var users = await db.get("TelegramUsers", "json");
  if (!users || typeof users !== "object") users = {};

  // Reverse-lookup: find ALL phone numbers linked to this chatId
  var matchedPhones = tgPhonesForChat(users, chatId);

  if (matchedPhones.length === 0) {
    await sendTelegram(token, "sendMessage", {
      chat_id: chatId,
      text:
        "You haven't linked your registration yet.\n\n" +
        'Register at the mock test website and click the "Get Telegram Reminders" link on your success page.',
      reply_markup: getReplyKeyboard()
    });
    return;
  }

  var regs = await db.get("Registrations", "json");
  if (!Array.isArray(regs)) regs = [];
  regs = regs.map(correctRegistration);

  var matchedRegs = [];
  for (var j = 0; j < regs.length; j++) {
    var rp = String(regs[j].Phone || regs[j].phone || "").replace(/\D/g, "").slice(-9);
    if (matchedPhones.includes(rp)) {
      matchedRegs.push(regs[j]);
    }
  }

  if (matchedRegs.length === 0) {
    await sendTelegram(token, "sendMessage", {
      chat_id: chatId,
      text:
        "⚠️ Your phone is linked but no active registration was found.\n" +
        "Your registration may have been cancelled.",
      reply_markup: getReplyKeyboard()
    });
    return;
  }

  var settings = await db.get("Settings", "json") || {};
  var testDateStr = "";
  if (settings.test_date) {
    var d = new Date(settings.test_date);
    var dUZT = new Date(d.getTime() + UZT_OFFSET_MS);
    testDateStr = dUZT.getDate() + " " + MONTHS[dUZT.getMonth()] + " " + dUZT.getFullYear();
  }

  var botTexts = await loadBotTexts(db);
  var msg = "📋 <b>Your Registration Status</b>\n\nYour reminders are fully active! ✅\n\n";
  for (var k = 0; k < matchedRegs.length; k++) {
    var reg = matchedRegs[k];
    var name = reg.Name || reg.name || "Student";
    var session = String(reg.Session || reg.session || "").replace(/ \(est\.\)$/, "");
    var examType = reg.ExamType || reg.examtype || "";
    var speakTime = String(reg.SpeakingTime || "").replace(/ \(est\.\)$/, "");
    var mainTime = String(reg.MainTime || "").replace(/ \(est\.\)$/, "");
    var school = reg.School || reg.school || "";

    msg += "👤 <b>" + escHtml(name) + "</b>\n" +
      formatStudentNotification(
        name,
        session,
        examType,
        speakTime,
        mainTime,
        testDateStr,
        school,
        "",
        false,
        reg.CandidateNumber || reg.candidatenumber,
        botTexts,
        buildRegularCtx(settings)
      ) + "\n\n";
  }

  await sendTelegram(token, "sendMessage", {
    chat_id: chatId,
    text: msg.trim(),
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: getReplyKeyboard()
  });
}

// /candidate — show candidate numbers of linked students
async function botCandidateNumber(db, token, chatId) {
  var users = await db.get("TelegramUsers", "json");
  if (!users || typeof users !== "object") users = {};

  // Reverse-lookup: find ALL phone numbers linked to this chatId
  var matchedPhones = tgPhonesForChat(users, chatId);

  if (matchedPhones.length === 0) {
    await sendTelegram(token, "sendMessage", {
      chat_id: chatId,
      text:
        "You haven't linked your registration yet.\n\n" +
        'Register at the mock test website and click the "Get Telegram Reminders" link on your success page.',
      reply_markup: getReplyKeyboard()
    });
    return;
  }

  var regs = await db.get("Registrations", "json");
  if (!Array.isArray(regs)) regs = [];
  regs = regs.map(correctRegistration);

  var matchedRegs = [];
  for (var j = 0; j < regs.length; j++) {
    var rp = String(regs[j].Phone || regs[j].phone || "").replace(/\D/g, "").slice(-9);
    if (matchedPhones.includes(rp)) {
      matchedRegs.push(regs[j]);
    }
  }

  if (matchedRegs.length === 0) {
    await sendTelegram(token, "sendMessage", {
      chat_id: chatId,
      text:
        "⚠️ Your phone is linked but no active registration was found.\n" +
        "Your registration may have been cancelled.",
      reply_markup: getReplyKeyboard()
    });
    return;
  }

  var msg = "🆔 <b>Your Candidate Number(s)</b>\n\nTap to copy:\n\n";
  for (var k = 0; k < matchedRegs.length; k++) {
    var reg = matchedRegs[k];
    var name = reg.Name || reg.name || "Student";
    var cn = reg.CandidateNumber || reg.candidatenumber || "N/A";
    msg += "👤 <b>" + escHtml(name) + "</b>: <code>" + escHtml(cn) + "</code>\n";
  }

  await sendTelegram(token, "sendMessage", {
    chat_id: chatId,
    text: msg.trim(),
    parse_mode: "HTML",
    reply_markup: getReplyKeyboard()
  });
}

// ==========================================================
// RESULT PRIVACY — phone verification before any result file
// ==========================================================
// A result file carries a candidate's scores and personal document, so the
// bot releases it only to the phone number registered for that candidate.
// Pending requests live per chat for 10 minutes with a 3-attempt cap.
const RESULT_VERIFY_KEY = "ResultVerify";
const RESULT_VERIFY_TTL_MS = 10 * 60 * 1000;
const RESULT_VERIFY_MAX_ATTEMPTS = 3;

async function readVerifyMap(db) {
  var map = {};
  try {
    var stored = await db.get(RESULT_VERIFY_KEY, "json");
    if (stored && typeof stored === "object") map = stored;
  } catch (e) {
    map = {};
  }
  var now = Date.now();
  var cleaned = {};
  var changed = false;
  Object.keys(map).forEach(function (k) {
    var s = map[k];
    if (s && s.ts && now - s.ts < RESULT_VERIFY_TTL_MS) {
      cleaned[k] = s;
    } else {
      changed = true;
    }
  });
  if (changed) {
    try {
      await db.put(RESULT_VERIFY_KEY, JSON.stringify(cleaned));
    } catch (e) {}
  }
  return cleaned;
}

async function getVerifyState(db, chatId) {
  var map = await readVerifyMap(db);
  return map[String(chatId)] || null;
}

async function putVerifyState(db, chatId, state) {
  var map = await readVerifyMap(db);
  map[String(chatId)] = state;
  try {
    await db.put(RESULT_VERIFY_KEY, JSON.stringify(map));
  } catch (e) {}
}

async function clearVerifyState(db, chatId) {
  var map = await readVerifyMap(db);
  if (!map[String(chatId)]) return;
  delete map[String(chatId)];
  try {
    await db.put(RESULT_VERIFY_KEY, JSON.stringify(map));
  } catch (e) {}
}

// Step 1: candidate number entered — ask for the registered phone.
async function botRequestResultByCandidate(db, token, chatId, env, cn) {
  var candidate = String(cn).trim();
  await putVerifyState(db, chatId, { cn: candidate, attempts: 0, ts: Date.now() });
  await sendTelegram(token, "sendMessage", {
    chat_id: chatId,
    text:
      "🔒 <b>Result access check</b>\n\n" +
      "Results contain personal scores, so we confirm who is asking before anything is sent.\n\n" +
      "Reply with the <b>phone number you registered with</b> — last 9 digits, e.g. <code>901234567</code>.\n\n" +
      "Requested candidate: <code>" + escHtml(candidate) + "</code>\n" +
      "<i>Send /cancel to stop. Three attempts.</i>",
    parse_mode: "HTML",
    reply_markup: getReplyKeyboard()
  });
}

// Step 2: a reply arrives while a request is pending.
// Returns true when it consumed the message.
async function handlePendingVerification(db, token, chatId, env, text) {
  var state = await getVerifyState(db, chatId);
  if (!state) return false;

  if (text === "/cancel" || text.toLowerCase() === "cancel") {
    await clearVerifyState(db, chatId);
    await sendTelegram(token, "sendMessage", {
      chat_id: chatId,
      text: "Cancelled. Nothing was released.",
      reply_markup: getReplyKeyboard()
    });
    return true;
  }

  var digits = String(text).replace(/\D/g, "");
  // Release only on a plausible phone reply; other commands keep working.
  if (digits.length < 9 || digits.length > 13) return false;

  var last9 = digits.slice(-9);
  var regs = await db.get("Registrations", "json");
  if (!Array.isArray(regs)) regs = [];
  regs = regs.map(correctRegistration);
  var cnNorm = String(state.cn).trim();
  var matched = regs.some(function (r) {
    var rcn = String(r.CandidateNumber || r.candidatenumber || "").trim();
    if (rcn !== cnNorm) return false;
    var rp = String(r.Phone || r.phone || "").replace(/\D/g, "").slice(-9);
    return rp && rp === last9;
  });
  if (!matched) {
    // After the test-day cleanup the registration is gone; the ledger keeps
    // candidate number + phone so results can still be released.
    var ledger = (await db.get("CandidateLedger", "json")) || {};
    matched = !!(ledger[cnNorm] && ledger[cnNorm].p && ledger[cnNorm].p === last9);
  }

  if (matched) {
    await clearVerifyState(db, chatId);
    await sendTelegram(token, "sendMessage", {
      chat_id: chatId,
      text: "✅ Identity verified. Sending the result file now.",
      reply_markup: getReplyKeyboard()
    });
    await botResultsByCandidateNumber(db, token, chatId, env, cnNorm);
    return true;
  }

  var attempts = (state.attempts || 0) + 1;
  if (attempts >= RESULT_VERIFY_MAX_ATTEMPTS) {
    await clearVerifyState(db, chatId);
    await sendTelegram(token, "sendMessage", {
      chat_id: chatId,
      text:
        "❌ We could not verify those details. This result request is closed.\n\n" +
        "Send /results to try again, or contact the mock test desk if your phone number changed.",
      reply_markup: getReplyKeyboard()
    });
  } else {
    await putVerifyState(db, chatId, { cn: state.cn, attempts: attempts, ts: Date.now() });
    await sendTelegram(token, "sendMessage", {
      chat_id: chatId,
      text:
        "❌ That phone number does not match our records.\n\n" +
        "<b>" + (RESULT_VERIFY_MAX_ATTEMPTS - attempts) + " attempt(s) left.</b> " +
        "Send /cancel to stop.",
      parse_mode: "HTML"
    });
  }
  return true;
}

// /results — search and retrieve IELTS results HTML & Band Scores
async function botResults(db, token, chatId, env) {
  var users = mergeTgMaps(
    await db.get("TelegramUsers", "json") || {},
    await db.get("TelegramDirectory", "json") || {}
  );

  // Reverse-lookup: find ALL phone numbers linked to this chatId
  var matchedPhones = tgPhonesForChat(users, chatId);

  var regs = await db.get("Registrations", "json");
  if (!Array.isArray(regs)) regs = [];
  regs = regs.map(correctRegistration);

  var candidateNumbersToSearch = new Set();
  for (var j = 0; j < regs.length; j++) {
    var rp = String(regs[j].Phone || regs[j].phone || "").replace(/\D/g, "").slice(-9);
    if (matchedPhones.includes(rp)) {
      var cn = regs[j].CandidateNumber || regs[j].candidatenumber;
      if (cn) candidateNumbersToSearch.add(String(cn).trim());
    }
  }

  // Candidates from earlier test cycles (registrations already cleaned up).
  var ledgerForChat = (await db.get("CandidateLedger", "json")) || {};
  Object.keys(ledgerForChat).forEach(function (lcn) {
    var e = ledgerForChat[lcn];
    if (e && e.p && matchedPhones.includes(e.p)) candidateNumbersToSearch.add(lcn);
  });

  // Also check KV Results store for candidate numbers matching this chatId
  var resultsList = await db.get("Results", "json") || [];
  for (var r of resultsList) {
    if (r.ChatId === chatId && r.CandidateNumber) {
      candidateNumbersToSearch.add(String(r.CandidateNumber).trim());
    }
  }

  if (candidateNumbersToSearch.size === 0) {
    // Database cleared or no active link: prompt user for their Candidate Number!
    await sendTelegram(token, "sendMessage", {
      chat_id: chatId,
      text:
        "📊 <b>Retrieve Your IELTS Mock Test Results</b>\n\n" +
        "No active registration link found for this chat (or database test records were cleared).\n\n" +
        "<b>To get your results:</b>\n" +
        "Please reply with your <b>6-digit Candidate Number</b> (e.g. <code>847291</code>).\n\n" +
        "<i>You can find your Candidate Number on your registration receipt or mock test desk label.</i>",
      parse_mode: "HTML",
      reply_markup: getReplyKeyboard()
    });
    return;
  }

  var cnsArray = Array.from(candidateNumbersToSearch);
  for (var c = 0; c < cnsArray.length; c++) {
    await botResultsByCandidateNumber(db, token, chatId, env, cnsArray[c]);
  }
}

// Search and return result by Candidate Number
async function botResultsByCandidateNumber(db, token, chatId, env, cn) {
  cn = String(cn).trim();
  if (!cn) return;

  await sendTelegram(token, "sendMessage", {
    chat_id: chatId,
    text: "🔍 Searching for IELTS Mock results for Candidate Number <code>" + escHtml(cn) + "</code>...",
    parse_mode: "HTML",
    reply_markup: getReplyKeyboard()
  });

  var foundAny = false;

  // 1. Fetch fresh scores for this candidate from Google Sheets if available
  try {
    if (gasUrl(env)) {
      var gasRes = await gasCall(env, { method: "GET", sheet: "Results" });
      if (gasRes.ok) {
        var freshData = gasRes.body;
        if (Array.isArray(freshData) && freshData.length > 0) {
          var matchedFresh = freshData.find(r => String(r.CandidateNumber || r.candidateNumber || r.candidate_number || "").trim() === cn);
          if (matchedFresh) {
            var currentKVList = await db.get("Results", "json") || [];
            var kvIdx = currentKVList.findIndex(r => String(r.CandidateNumber || "").trim() === cn);
            var normalizedFresh = {
              CandidateNumber: cn,
              Name: matchedFresh.Name || matchedFresh.name || "Candidate",
              Listening: formatCommaScore(matchedFresh.Listening || matchedFresh.ListeningBandScore || matchedFresh.listening),
              Reading: formatCommaScore(matchedFresh.Reading || matchedFresh.ReadingBandScore || matchedFresh.reading),
              Writing: formatCommaScore(matchedFresh.Writing || matchedFresh.WritingBandScore || matchedFresh.writing),
              Speaking: formatCommaScore(matchedFresh.Speaking || matchedFresh.SpeakingBandScore || matchedFresh.speaking),
              Overall: formatCommaScore(matchedFresh.Overall || matchedFresh.OverallBandScore || matchedFresh.overall),
              TestID: matchedFresh.TestID || matchedFresh.testId || "Mock_Exam",
              Timestamp: matchedFresh.Timestamp || matchedFresh.timestamp || new Date().toISOString()
            };
            if (kvIdx >= 0) {
              currentKVList[kvIdx] = Object.assign({}, currentKVList[kvIdx], normalizedFresh);
            } else {
              currentKVList.push(normalizedFresh);
            }
            await db.put("Results", JSON.stringify(currentKVList));
          }
        }
      }
    }
  } catch (e) {
    // Quiet fallback to existing KV data
  }

  // 2. Search KV Results Sheet for instant band score summary
  try {
    var resultsList = await db.get("Results", "json") || [];
    var matchedResult = resultsList.find(r => String(r.CandidateNumber || "").trim() === cn);

    if (matchedResult) {
      foundAny = true;
      var name = matchedResult.Name || "Candidate";
      var lScore = formatCommaScore(matchedResult.Listening || matchedResult.ListeningBandScore);
      var rScore = formatCommaScore(matchedResult.Reading || matchedResult.ReadingBandScore);
      var wScore = formatCommaScore(matchedResult.Writing || matchedResult.WritingBandScore);
      var sScore = formatCommaScore(matchedResult.Speaking || matchedResult.SpeakingBandScore);
      var overallScore = formatCommaScore(matchedResult.Overall || matchedResult.OverallBandScore);

      var isLR = (wScore === "-" && sScore === "-");

      var scoreMsg = "";
      if (isLR) {
        scoreMsg = "📊 <b>IELTS Mock Exam Results (L&R)</b>\n\n" +
          "👤 <b>Candidate:</b> " + escHtml(name) + "\n" +
          "🆔 <b>Candidate No:</b> <code>" + escHtml(cn) + "</code>\n\n" +
          "🎧 <b>Listening Band:</b> " + escHtml(lScore) + "\n" +
          "📖 <b>Reading Band:</b> " + escHtml(rScore) + "\n";
      } else {
        scoreMsg = "📊 <b>Official IELTS Mock Exam Results</b>\n\n" +
          "👤 <b>Candidate:</b> " + escHtml(name) + "\n" +
          "🆔 <b>Candidate No:</b> <code>" + escHtml(cn) + "</code>\n\n" +
          "🎧 <b>Listening Band:</b> " + escHtml(lScore) + "\n" +
          "📖 <b>Reading Band:</b> " + escHtml(rScore) + "\n" +
          "✍️ <b>Writing Band:</b> " + escHtml(wScore) + "\n" +
          "🗣️ <b>Speaking Band:</b> " + escHtml(sScore) + "\n" +
          "⭐ <b>Overall Band Score:</b> <b>" + escHtml(overallScore) + "</b>\n";
      }

      await sendTelegram(token, "sendMessage", {
        chat_id: chatId,
        text: scoreMsg.trim(),
        parse_mode: "HTML",
        reply_markup: getReplyKeyboard()
      });
    }
  } catch (err) {
    console.error("Error searching Results KV for candidate " + cn, err);
  }

  // 3. Search Google Drive for full HTML result document (send ONLY the latest file)
  var targetUrl = env.RESULTS_UPLOAD_URL || "https://script.google.com/macros/s/AKfycbx_2KtfAOmA59QRSaXMFRkq0aa4ovsrjBPLcvFCX8JZSoVHC-oVf0i3dU6ju10KUaxS2w/exec";
  try {
    // The Drive script only answers search/getFile when GAS_SECRET is supplied.
    var searchRes = await gasCall(env, { action: "search", candidateNumber: cn }, targetUrl);

    if (searchRes.ok) {
      var searchResult = searchRes.body;

      if (searchResult && searchResult.ok && Array.isArray(searchResult.files) && searchResult.files.length > 0) {
        var filesList = searchResult.files;
        // Sort descending by timestamp so the latest document comes first
        filesList.sort(function(a, b) {
          var tA = new Date(a.created || a.createdTime || a.modifiedDate || a.date || 0).getTime();
          var tB = new Date(b.created || b.createdTime || b.modifiedDate || b.date || 0).getTime();
          return tB - tA;
        });

        // Pick only the latest file to prevent duplicate file transmissions
        var fileInfo = filesList[0];
        var fileRes = await gasCall(env, { action: "getFile", fileId: fileInfo.id }, targetUrl);
        if (fileRes.ok) {
          var fileData = fileRes.body;
          if (fileData && fileData.ok && fileData.html) {
            const formData = new FormData();
            formData.append("chat_id", chatId);
            const htmlBlob = new Blob([fileData.html], { type: "text/html" });
            formData.append("document", htmlBlob, fileData.name || ("IELTS_Result_" + cn + ".html"));
            formData.append("caption", "📄 Official IELTS Result Document (Candidate #" + cn + ")");
            formData.append("reply_markup", JSON.stringify(getReplyKeyboard()));

            await fetch("https://api.telegram.org/bot" + token + "/sendDocument", {
              method: "POST",
              body: formData
            });
            foundAny = true;
          }
        }
      }
    }
  } catch (e) {
    console.error("Google Drive fetch error for Candidate ID " + cn, e);
  }

  if (!foundAny) {
    await sendTelegram(token, "sendMessage", {
      chat_id: chatId,
      text: "📭 No test document found yet for Candidate Number <code>" + escHtml(cn) + "</code>.\n\n" +
            "Please verify your Candidate Number or check back after your test results have been processed and uploaded by your examiner.",
      parse_mode: "HTML",
      reply_markup: getReplyKeyboard()
    });
  }
}

async function botLocation(db, token, chatId) {
  var texts = await loadBotTexts(db);
  await sendTelegram(token, "sendMessage", {
    chat_id: chatId,
    text: texts.bot_text_location,
    parse_mode: "HTML",
    disable_web_page_preview: false,
    reply_markup: getReplyKeyboard()
  });
}

// /rules
async function botRules(db, token, chatId) {
  var texts = await loadBotTexts(db);
  await sendTelegram(token, "sendMessage", {
    chat_id: chatId,
    text: texts.bot_text_rules,
    parse_mode: "HTML",
    reply_markup: getReplyKeyboard()
  });
}

// Admin: /send_now — force-send reminders to all linked students
async function botSendNow(db, token, chatId) {
  await sendTelegram(token, "sendMessage", {
    chat_id: chatId,
    text: "⏳ Sending reminders to all linked students concurrently...",
  });

  var result = await sendAllReminders(db, token);

  var msg =
    "✅ <b>Done!</b>\n\n" +
    "📧 Sent: <b>" + result.sent + "</b>\n" +
    "❌ Failed: <b>" + result.failed + "</b>\n" +
    "🔗 Not linked: <b>" + result.unlinked + "</b>";

  if (result.error) {
    msg += "\n⚠️ " + result.error;
  }

  msg += "\n\n<i>Note: Manual broadcast uses concurrency to reduce webhook execution times. For extremely large student volumes (>200), relying on the automated daily CRON trigger is recommended to prevent script execution timeouts.</i>";

  await sendTelegram(token, "sendMessage", {
    chat_id: chatId,
    text: msg,
    parse_mode: "HTML",
  });
}

// Admin: /stats — show registration & bot statistics
async function botStats(db, token, chatId) {
  var regs = await db.get("Registrations", "json");
  if (!Array.isArray(regs)) regs = [];
  regs = regs.map(correctRegistration);

  var users = await db.get("TelegramUsers", "json");
  if (!users || typeof users !== "object") users = {};

  var totalStudents = regs.length;
  var linked = 0;
  for (var i = 0; i < regs.length; i++) {
    var ph = String(regs[i].Phone || regs[i].phone || "").replace(/\D/g, "").slice(-9);
    if (tgChatsForPhone(users, ph).length) linked++;
  }
  var unlinked = totalStudents - linked;

  var settings = await db.get("Settings", "json");
  if (!settings || typeof settings !== "object") settings = {};
  var testDateStr = settings.test_date || null;
  var reminderSent = settings.reminder_sent || "Never";

  var msg =
    "📊 <b>Bot Statistics</b>\n\n" +
    "👥 Total registered: <b>" + totalStudents + "</b>\n" +
    "✅ Linked to Telegram: <b>" + linked + "</b>\n" +
    "❌ Not linked: <b>" + unlinked + "</b>";

  if (testDateStr) {
    var d = new Date(testDateStr);
    var dUZT = new Date(d.getTime() + UZT_OFFSET_MS);
    msg +=
      "\n\n📅 Test date: <b>" +
      dUZT.getDate() + " " + MONTHS[dUZT.getMonth()] + " " + dUZT.getFullYear() +
      "</b>";
  } else {
    msg += "\n\n📅 Test deadline: <i>Not set</i>";
  }

  msg += "\n📧 Last reminder: <b>" + reminderSent + "</b>";

  await sendTelegram(token, "sendMessage", {
    chat_id: chatId,
    text: msg,
    parse_mode: "HTML",
  });
}

var MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

// Send reminder messages to all linked students
async function sendAllReminders(db, token) {
  if (!token)
    return { sent: 0, failed: 0, unlinked: 0, error: "No bot token" };

  var settings = await db.get("Settings", "json");
  if (!settings || typeof settings !== "object") settings = {};

  // Fall back to regular_arrival_at when test_date isn't set (Regular mode anchor).
  var testDateStr = settings.test_date || settings.regular_arrival_at;
  if (!testDateStr)
    return { sent: 0, failed: 0, unlinked: 0, error: "No test/arrival date set" };

  // Format test date for display
  var testDate = new Date(testDateStr);
  var testDateUZT = new Date(testDate.getTime() + UZT_OFFSET_MS);
  var formattedTestDateStr =
    testDateUZT.getDate() + " " +
    MONTHS[testDateUZT.getMonth()] + " " +
    testDateUZT.getFullYear();

  var regs = await db.get("Registrations", "json");
  if (!Array.isArray(regs)) regs = [];
  regs = regs.map(correctRegistration);

  var users = await db.get("TelegramUsers", "json");
  if (!users || typeof users !== "object") users = {};
  var botTexts = await loadBotTexts(db);

  var sent = 0, failed = 0, unlinked = 0;

  // Process registrations concurrently in chunks of 5
  const CONCURRENCY = 5;
  for (let i = 0; i < regs.length; i += CONCURRENCY) {
    const chunk = regs.slice(i, i + CONCURRENCY);
    await Promise.all(
      chunk.map(async (reg) => {
        var cids = tgChatsForPhone(users, reg.Phone || reg.phone);
        var cid = cids.length ? cids[0] : "";
        if (!cid) {
          unlinked++;
          return;
        }

        var name = reg.Name || reg.name || "Student";
        var session = String(reg.Session || reg.session || "").replace(
          / \(est\.\)$/,
          "",
        );
        var examType = reg.ExamType || reg.examtype || "";
        var speakTime = String(reg.SpeakingTime || "").replace(/ \(est\.\)$/, "");
        var mainTime = String(reg.MainTime || "").replace(/ \(est\.\)$/, "");

        // Template variables — only {name} is supported on the reminder header.
        var header = applyBotVars(botTexts.bot_text_reminder_header_template, {
          name: escHtml(name),
        });

        var msg = formatStudentNotification(
          name,
          session,
          examType,
          speakTime,
          mainTime,
          formattedTestDateStr,
          reg.School || reg.school || "",
          header,
          true,
          reg.CandidateNumber || reg.candidatenumber,
          botTexts,
          buildRegularCtx(settings)
        );

        try {
          var res = await sendTelegram(token, "sendMessage", {
            chat_id: cid,
            text: msg,
            parse_mode: "HTML",
            disable_web_page_preview: true,
          });
          if (res && res.ok) {
            sent++;
          } else {
            failed++;
          }
        } catch (e) {
          failed++;
        }
      })
    );
  }

  return { sent: sent, failed: failed, unlinked: unlinked };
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
    "👋 <b>Welcome to the Mock Test Reminder Bot!</b>\n\n" +
    "To receive reminders, register on the website and click the Telegram link on the success page.\n\n" +
    "👇 <b>Use the keyboard below to manage your registration:</b>",
  bot_text_help: "Here is what I can do! Tap a button on your keyboard below:",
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
    "❌ <b>Registration Cancelled</b>\n\nYour mock test registration has been successfully cancelled. If this was a mistake, please register again on the website.",
  bot_text_reminder_header_template:
    "📋 <b>Mock Test Reminder</b>\n\nHello, {name}! 👋\n\nYour mock test is <b>TOMORROW</b>.",
  bot_text_reminder_tips:
    "💡 <b>Important Tips:</b>\n" +
    "• Arrive 10 minutes early with a pen/pencil and paper.\n" +
    "{alarm}" +
    "\nGood luck! 🍀",
  // Regular-mode templates — used when a registration row has no MainTime/SpeakingTime.
  // Same {name}/{alarm} substitution pattern as the CDI templates.
  bot_text_regular_header:
    "📋 <b>Mock Test Reminder</b>\n\nHello, {name}! 👋\n\nYour mock test is <b>TOMORROW</b>.",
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
    "Reply here if you have already paid or need help.",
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

  var mainStartMin = getSessionMinutes(mt || s);

  if (et.toLowerCase() === "speaking") {
    msg += "📝 Exam Type: <b>Speaking First</b> (Speaking before main exam)\n";
    if (st) msg += "🎤 Speaking First: <b>" + escHtml(st) + "</b>\n";
    if (mt) msg += "📋 Main Exam: <b>" + escHtml(mt) + "</b>\n";
    msg += "\n" + locationLine + "\n";

    if (!isNaN(mainStartMin)) {
      var speakEnd = formatMinutesToHHMM(mainStartMin - 10);
      msg += "\n⚠️ <i>Note: There is a 10-minute transition break after the speaking session ends at " + speakEnd + ". Your main exam starts at " + (mt || formatMinutesToHHMM(mainStartMin)) + ".</i>";
    }
  } else {
    msg += "📝 Exam Type: <b>Main First</b> (Listening, Reading, Writing first)\n";
    if (st) msg += "🎤 Speaking Time: <b>" + escHtml(st) + "</b>\n";
    msg += "\n" + locationLine + "\n";

    if (!isNaN(mainStartMin)) {
      var mainEnd = formatMinutesToHHMM(mainStartMin + 150);
      var firstSpeak = formatMinutesToHHMM(mainStartMin + 160);
      msg += "\n⚠️ <i>Note: There is a 10-minute transition break after your main exam ends at " + mainEnd + ". Speaking tests start at " + firstSpeak + " (your specific slot is at " + st + ").</i>";
    }
  }

  if (school) msg += "\n🏫 School: " + escHtml(school);

  if (isReminder) {
    var alarmLine = "";
    var alarm = suggestAlarm(s);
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

  // POST /api/admin/send-results-notifications — broadcast evaluated band scores directly from Google Sheets / Results sheet to candidates
  if (subPath === "/admin/send-results-notifications" && method === "POST") {
    const targetUrl = env.GAS_URL || APP_SCRIPT_URL;
    let resultsList = await db.get("Results", "json") || [];

    // 1. Fetch fresh evaluated scores directly from Google Sheets "Results" sheet
    if (targetUrl && !targetUrl.includes("PASTE_YOUR_WEB")) {
      try {
        const gasRes = await gasCall(env, { method: "GET", sheet: "Results", path: "" });
        const gasResp = { ok: gasRes.ok, json: async () => gasRes.body };
        if (gasResp.ok) {
          const freshData = await gasResp.json();
          if (Array.isArray(freshData) && freshData.length > 0) {
            resultsList = freshData.map(r => ({
              CandidateNumber: String(r.CandidateNumber || r.candidateNumber || r.candidate_number || "").trim(),
              Name: r.Name || r.name || r.student_name || "Candidate",
              Listening: formatCommaScore(r.Listening || r.ListeningBandScore || r.listening),
              Reading: formatCommaScore(r.Reading || r.ReadingBandScore || r.reading),
              Writing: formatCommaScore(r.Writing || r.WritingBandScore || r.writing),
              Speaking: formatCommaScore(r.Speaking || r.SpeakingBandScore || r.speaking),
              Overall: formatCommaScore(r.Overall || r.OverallBandScore || r.overall),
              TestID: r.TestID || r.testId || "Mock_Exam",
              Timestamp: r.Timestamp || r.timestamp || new Date().toISOString()
            }));
            await db.put("Results", JSON.stringify(resultsList));
          }
        }
      } catch (gasErr) {
        console.warn("GAS fetch for Results sheet fallback:", gasErr);
      }
    }

    // Current links plus links kept from earlier test cycles, so results that
    // arrive after the cleanup still reach the student.
    const usersMap = mergeTgMaps(
      await db.get("TelegramUsers", "json") || {},
      await db.get("TelegramDirectory", "json") || {}
    );
    const candMap = await db.get("TelegramCandidateNumbers", "json") || {};
    const regsList = await db.get("Registrations", "json") || [];
    const ledgerMap = await db.get("CandidateLedger", "json") || {};

    let sentCount = 0;
    let totalProcessed = 0;

    function isUnscored(val) {
      if (val == null) return true;
      const s = String(val).trim().toLowerCase();
      return s === "" || s === "-" || s === "n/a" || s === "not included" || s === "none" || s === "pending evaluation" || s === "pending";
    }

    for (const r of resultsList) {
      totalProcessed++;
      const cn = String(r.CandidateNumber || r.candidateNumber || r.candidate_number || "").trim();
      const name = r.Name || r.name || r.student_name || "Candidate";
      if (!cn) continue;

      let targetChatId = null;

      // Match by candidate number in TelegramCandidateNumbers
      for (const cid in candMap) {
        const cns = Array.isArray(candMap[cid]) ? candMap[cid] : [candMap[cid]];
        if (cns.includes(cn)) {
          targetChatId = cid;
          break;
        }
      }

      // Match by Registration phone number -> TelegramUsers[phone]
      // (Was usersMap[phone], which is a LIST of chats: Telegram rejected it
      // while the result was still counted as sent.)
      if (!targetChatId && Array.isArray(regsList)) {
        const reg = regsList.find(rg => String(rg.CandidateNumber || rg.candidatenumber || "").trim() === cn);
        const phone = reg ? (reg.Phone || reg.phone) : (ledgerMap[cn] && ledgerMap[cn].p);
        if (phone) targetChatId = tgFirstChat(usersMap, phone) || null;
      }

      if (targetChatId && token) {
        const lBand = formatCommaScore(r.Listening || r.ListeningBandScore || r.listening);
        const rBand = formatCommaScore(r.Reading || r.ReadingBandScore || r.reading);
        const wBand = formatCommaScore(r.Writing || r.WritingBandScore || r.writing);
        const sBand = formatCommaScore(r.Speaking || r.SpeakingBandScore || r.speaking);
        const overallBand = formatCommaScore(r.Overall || r.OverallBandScore || r.overall);

        const isLR = (wBand === "-" && sBand === "-");
        let msg = "";

        if (isLR) {
          msg = "📊 <b>IELTS Mock Exam Results (Listening & Reading)</b>\n\n" +
            "👤 <b>Candidate:</b> " + escHtml(name) + "\n" +
            "🆔 <b>Candidate No:</b> <code>" + escHtml(cn) + "</code>\n\n" +
            "🎧 <b>Listening Band:</b> " + escHtml(lBand) + "\n" +
            "📖 <b>Reading Band:</b> " + escHtml(rBand) + "\n\n" +
            "<i>Great effort on your exam!</i>";
        } else {
          msg = "📊 <b>Official IELTS Mock Exam Final Results</b>\n\n" +
            "👤 <b>Candidate:</b> " + escHtml(name) + "\n" +
            "🆔 <b>Candidate No:</b> <code>" + escHtml(cn) + "</code>\n\n" +
            "🎧 <b>Listening Band:</b> " + escHtml(lBand) + "\n" +
            "📖 <b>Reading Band:</b> " + escHtml(rBand) + "\n" +
            "✍️ <b>Writing Band:</b> " + escHtml(wBand) + "\n" +
            "🗣️ <b>Speaking Band:</b> " + escHtml(sBand) + "\n" +
            "⭐ <b>Overall Band Score:</b> <b>" + escHtml(overallBand) + "</b>\n\n" +
            "<i>Congratulations on completing your mock test!</i>";
        }

        try {
          const tgRes = await sendTelegram(token, "sendMessage", {
            chat_id: targetChatId,
            text: msg,
            parse_mode: "HTML",
            reply_markup: getReplyKeyboard()
          });
          if (tgRes && tgRes.ok) sentCount++;
          else console.error("Result notification refused for candidate " + cn, tgRes && tgRes.description);
        } catch (err) {
          console.error("Failed to send result notification to candidate " + cn, err);
        }
      }
    }

    return jsonResp({ ok: true, sentCount, totalProcessed }, 200);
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
    if (ADMIN_TELEGRAM_ID) targets.push(ADMIN_TELEGRAM_ID);
    if (Array.isArray(regs)) {
      for (const r of regs) {
        const cn = String(r.CandidateNumber || r.candidatenumber || "").trim();
        if (!cn || previewRows.indexOf(cn) === -1) continue;
        tgChatsForPhone(users, r.Phone || r.phone).forEach((cid) => {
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
// Audience: "all_linked" | { sessionId?, examType?, school? }
async function resolveAudience(audience, db) {
  const users = (await db.get("TelegramUsers", "json")) || {};
  if (audience === "all_linked" || !audience) {
    return Object.values(users).filter((v) => v);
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
    tgChatsForPhone(users, r.Phone || r.phone).forEach((cid) => {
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
      await sendTelegram(token, "sendMessage", {
        chat_id: ADMIN_TELEGRAM_ID,
        text:
          "📣 <b>Broadcast complete</b>\n" +
          "Sent: <b>" + rec.sent.length + "</b>\n" +
          "Failed: <b>" + rec.failed.length + "</b>\n" +
          "Recipients: <b>" + rec.recipients.length + "</b>",
        parse_mode: "HTML",
      });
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
    if (tgChatsForPhone(users, r.Phone || r.phone).length) linked++;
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
  if (!reg || typeof reg !== "object" || reg.LinkToken === undefined) return reg;
  const copy = Object.assign({}, reg);
  delete copy.LinkToken;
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
  var date = "";
  if (settings && settings.test_date) {
    var td = new Date(settings.test_date);
    if (!isNaN(td.getTime())) {
      var tdUZT = new Date(td.getTime() + UZT_OFFSET_MS);
      date = tdUZT.getDate() + " " + MONTHS[tdUZT.getMonth()] + " " + tdUZT.getFullYear();
    }
  }
  return String(template || "")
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

  var sent = 0, failed = 0, unlinked = 0;
  var seen = {};
  for (const reg of regs) {
    var cids = tgChatsForPhone(users, reg.Phone || reg.phone);
    if (!cids.length) { unlinked++; continue; }
    var msg = renderPaymentReminderText(template, reg, settings);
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
        if (res && res.ok) sent++; else failed++;
      } catch (e) { failed++; }
    }
  }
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

    // Self-heal the Registrations sheet once an hour in case a sync was lost.
    try {
      var mirrorRows = (await db.get("Registrations", "json")) || [];
      await syncRegistrationsMirror(env, Array.isArray(mirrorRows) ? mirrorRows : []);
    } catch (mErr) {
      console.warn("Hourly sheet mirror skipped:", mErr);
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
        await sendTelegram(token, "sendMessage", {
          chat_id: ADMIN_TELEGRAM_ID,
          text:
            "🔔 <b>Scheduled reminder fired</b>\n\n" +
            "Entry: <b>" + escHtml(entry.label || entry.id) + "</b>\n" +
            "📤 Sent: " + result.sent +
            "\n❌ Failed: " + result.failed +
            "\n🔗 Not linked: " + result.unlinked,
          parse_mode: "HTML",
        });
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
    return (cn && rCN === cn) || (!cn && phone && rPhone === phone);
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

  if (held >= capacity) {
    return new Response(
      JSON.stringify({
        error: "SPEAKING_SLOT_FULL",
        message: "That speaking slot was just taken by another candidate. Please choose another slot.",
      }),
      { status: 409, headers: corsHeaders }
    );
  }

  // Format speaking time to match Google Sheets standard format
  const formattedNewTime = newTime.indexOf("(est.)") !== -1 ? newTime : (newTime + " (est.)");
  rows[regIndex].SpeakingTime = formattedNewTime;
  rows[regIndex].speakingtime = formattedNewTime;
  await db.put("Registrations", JSON.stringify(rows));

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