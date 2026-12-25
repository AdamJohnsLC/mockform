// Step number of the result history page (#/history).
var HISTORY_STEP = 20;
// Startup renders rewrite the hash before init finishes, so keep the one the page opened with.
var OPENED_ON_HISTORY = location.hash === "#/history";
// All requests go through the Cloudflare proxy — token stays server-side
var API = "/api";

// Per-main-session config. Each session owns its own durations + buffer + teachers.
// `period` retained for backwards-compat display labels.
var VALID_SLOT_IDS = ["main_0800", "main_1040"];
var SLOTS = [
  {
    id: "main_0800",
    label: "08:00",
    period: "Morning",
    mainSeats: 10,
    mainDuration: 150,
    bufferMinutes: 10,
    speakingDuration: 15,
    teachers: 2,
    speakingEnabled: true,
  },
  {
    id: "main_1040",
    label: "10:40",
    period: "Midday",
    mainSeats: 10,
    mainDuration: 150,
    bufferMinutes: 10,
    speakingDuration: 15,
    teachers: 2,
    speakingEnabled: true,
  },
];
var MAX = 10;
// Day-level config — defaults derived from SLOTS in normalizeDayConfig().
var dayConfig = { dayStart: "08:00", dayClose: "13:10", dayCloseOverride: false };
var seats = {};
var step = 1; // 1=session, 6=speaking-grid, 5=exam-type (legacy), 2=details, 3=manage, 4=change-slot, 7=change-speak
var prevStep = null;
var form = { slot: null, speak: null, name: "", phone: "", school: "" };
var errors = {};
var submitting = false;
var loadError = false;
var loadErrorMsg = "";
var newSlotChoice = null;
// --- Admin & deadline ---
// The Worker checks the password and keeps the sign-in in a cookie this page can't read.
// "adminIn" only remembers to show the admin page after a reload.
var headerClickCount = 0;
var headerClickTimer = null;
var adminAuthenticated = false;
var adminStatus = "";
var deadline = null; // Date object or null
var testDate = null; // Date object for actual test day (Bot Reminders)
var cleanupDelayDays = 2; // Auto-cleanup delay in days
var adminActiveTab = "home"; // see ADMIN_NAV in overview.js
try { adminActiveTab = sessionStorage.getItem("adminTab") || "home"; } catch (e) {}
var adminSessionDraft = null; // working copy while editing sessions
var adminSaveTimer = null;
var HEADER_CLICK_RESET_MS = 1500; // ms window for 5-click trigger
var COUNTDOWN_THRESHOLD_MS = 24 * 60 * 60 * 1000; // show countdown within 24h
var MS_PER_HOUR = 3600000;
var MS_PER_MINUTE = 60000;
var adminStudentFilter = ""; // search filter for students tab
var adminStudentsLoadedAt = 0; // timestamp of last students load
var adminDayDraft = null; // working copy of dayConfig during admin edit
var adminRegularDraft = null; // working copy of regularConfig during admin edit

// --- Bot admin tab state ---
var adminBotSubtab = "texts"; // 'texts' | 'broadcast' | 'schedules' | 'stats'
var adminBotTexts = null; // loaded values keyed by setting key
var adminBotTextsLoading = false;
var adminBotTextsError = "";
var adminBotSchedules = null; // working copy (array)
var adminBotSchedulesLoaded = false;
var adminBotSchedulesError = "";
var adminBotBroadcastText = ""; // textarea contents
var adminBotBroadcastAudience = "all_linked";
var adminBotBroadcastPolling = false;
var adminBotActiveBroadcastId = null;
var adminBotActiveBroadcast = null; // last polled record
var adminBotBroadcastHistory = null; // array of summaries (last 10)
var adminPreviewRecipients = null; // candidate numbers that also get broadcast previews
var adminPreviewRecipientsLoaded = false;
var adminPreviewRecipientsSaving = false;
var adminBotStats = null;
var adminBotStatsLoading = false;
var adminBotStatsError = "";
var adminBotStatsTimer = null;
var adminPaymentReminder = null; // { enabled, hoursBefore, text, defaultText, firedFor, last, testDate }
var adminPaymentReminderLoading = false;
var adminPaymentReminderError = "";
var adminPaymentReminderSaving = false;
var BOT_SUBTABS = [
  { id: "texts", label: "Texts" },
  { id: "reminders", label: "Payment reminder" },
  { id: "broadcast", label: "Broadcast" },
  { id: "schedules", label: "Schedules" },
  { id: "stats", label: "Stats" },
  { id: "health", label: "Connection" },
];
// Ordered list of editable text keys + admin-facing labels.
var BOT_TEXT_FIELDS = [
  { key: "bot_text_rules", label: "Test rules (/rules)", rows: 8 },
  { key: "bot_text_welcome", label: "Welcome (/start no payload)", rows: 6 },
  { key: "bot_text_help", label: "/help line", rows: 2 },
  { key: "bot_text_location", label: "/location body", rows: 6 },
  { key: "bot_text_location_line", label: "Location line (embedded in notifications)", rows: 2 },
  { key: "bot_text_registration_success_prefix", label: "Registration success prefix", rows: 4 },
  { key: "bot_text_registration_updated_prefix", label: "Registration updated prefix", rows: 4 },
  { key: "bot_text_cancellation", label: "Cancellation message", rows: 4 },
  { key: "bot_text_reminder_header_template", label: "Reminder header (use {name} and {when})", rows: 4 },
  { key: "bot_text_reminder_tips", label: "Reminder tips section (use {alarm})", rows: 6 },
];

// Restore admin session from sessionStorage
try {
  if (sessionStorage.getItem("adminIn") === "1") {
    adminAuthenticated = true;
  }
} catch (e) {}

// --- Main+Speaking mode ---
var SPEAKING_SUFFIX = "_speaking"; // legacy — only used to read old data
var MAIN_DURATION_DEFAULT = 150; // fallback when a session is missing mainDuration
var SPEAK_DURATION_DEFAULT = 15;
var SPEAKING_GAP_DEFAULT = 10;
// Legacy aliases — some functions still reference these for fallback math.
var MAIN_DURATION = MAIN_DURATION_DEFAULT;
var SPEAK_DURATION = SPEAK_DURATION_DEFAULT;
var SPEAKING_GAP = SPEAKING_GAP_DEFAULT;
// Global registration mode: "cdi" (per-session picker, current default) or
// "regular" (no session list — every student arrives at one universal time).
// Legacy values "lr_only" and "main_speaking" both map to "cdi" on read.
var registrationMode = "cdi";
// Regular-mode config (only loaded/used when registrationMode === "regular").
var regularConfig = { arrivalAt: "", instructions: "" };
var examType = null; // legacy — kept for migration of old localStorage

// --- Local registration storage ---
function getRegistration() {
  try {
    var r = localStorage.getItem("mock_reg");
    if (!r) return null;
    var parsed = JSON.parse(r);
    // Schema validation — resilient parsing for developer code updates
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.name !== "string" || !parsed.name.trim()) return null;
    if (typeof parsed.phone !== "string") return null;
    if (!parsed.slotId || typeof parsed.slotId !== "string") parsed.slotId = "main_0800";
    if (!parsed.slotLabel || typeof parsed.slotLabel !== "string") parsed.slotLabel = "08:00";
    if (!parsed.school || typeof parsed.school !== "string") parsed.school = "Adam & John's";
    return parsed;
  } catch (e) {
    return null;
  }
}
function saveRegistration(data) {
  try {
    if (data && !data.cycleId) {
      var cid = currentCycleId();
      if (cid) data.cycleId = cid;
    }
    localStorage.setItem("mock_reg", JSON.stringify(data));
  } catch (e) {}
}
function clearRegistration() {
  try {
    localStorage.removeItem("mock_reg");
  } catch (e) {}
}
// The bot hold expired server-side: drop the local copy and start again.
function startOverFromExpired() {
  stopTgStatusPolling();
  clearRegistration();
  step = 1;
  render();
}

// --- Test cycle awareness ---
// A registration belongs to exactly one test cycle. The cycle id is the
// test_date from Settings, so when staff move the date forward the app can
// tell "you are registered" from "you were registered last time".
var staleReg = null;
var renewalAttempted = false;
function currentCycleId() {
  if (testDate && !isNaN(testDate.getTime())) {
    return "test-" + testDate.toISOString().slice(0, 10);
  }
  if (deadline && !isNaN(deadline.getTime())) {
    return "deadline-" + deadline.toISOString().slice(0, 10);
  }
  return null;
}
function isStaleRegistration(reg) {
  var cid = currentCycleId();
  if (!reg || !cid) return false;
  return reg.cycleId !== cid;
}

// --- Draft persistence ---
// Mid-flow answers survive a closed tab, a refresh or a phone switch.
var DRAFT_KEY = "mock_draft_v1";
var DRAFT_STEPS = [1, 5, 6, 2, 4, 7];
var DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
function saveDraft() {
  if (step === 99 || step === 10) return;
  if (DRAFT_STEPS.indexOf(step) === -1) return;
  try {
    localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({
        v: 1,
        step: step,
        mode: registrationMode,
        cycle: currentCycleId(),
        form: form,
        newSlotChoice: newSlotChoice,
        ts: Date.now(),
      })
    );
  } catch (e) {}
}
function readDraft() {
  try {
    var raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    var d = JSON.parse(raw);
    if (!d || d.v !== 1 || !d.ts) return null;
    if (Date.now() - d.ts > DRAFT_MAX_AGE_MS) return null;
    if (DRAFT_STEPS.indexOf(d.step) === -1) return null;
    if (!d.form || typeof d.form !== "object") return null;
    var cid = currentCycleId();
    if (cid && d.cycle && d.cycle !== cid) return null;
    return d;
  } catch (e) {
    return null;
  }
}
function clearDraft() {
  try {
    localStorage.removeItem(DRAFT_KEY);
  } catch (e) {}
}
function restoreDraft() {
  var d = readDraft();
  if (!d) return false;
  form.slot = d.form.slot || null;
  form.speak = d.form.speak || form.speak || null;
  form.name = typeof d.form.name === "string" ? d.form.name : "";
  form.phone = typeof d.form.phone === "string" ? d.form.phone : "";
  form.school = d.form.school || form.school;
  fillFromAccount();
  if (d.newSlotChoice) newSlotChoice = d.newSlotChoice;
  step = d.step;
  if (step === 6 && !form.slot) step = 1;
  return true;
}
function flushDraftOnHide() {
  saveDraft();
}
try {
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") saveDraft();
  });
  window.addEventListener("pagehide", saveDraft);
  window.addEventListener("beforeunload", saveDraft);
} catch (e) {}

// --- Time helpers (Main+Speaking mode) ---
function toMin(label) {
  if (!label) return 0;
  var p = String(label).split(":");
  return parseInt(p[0]) * 60 + parseInt(p[1]);
}
function toHHMM(m) {
  var h = Math.floor(m / 60) % 24,
    n = m % 60;
  return (h < 10 ? "0" : "") + h + ":" + (n < 10 ? "0" : "") + n;
}
// Pool id used by the Seats sheet for a 15-min speaking slot starting at HH:MM.
function speakPoolId(label) {
  return "speak_" + label.replace(":", "");
}
// Normalize a legacy `slot_NNNN` id to the new `main_NNNN` id used internally.
function normalizeSlotId(id) {
  if (typeof id !== "string") return id;
  if (id.indexOf("slot_") === 0) return "main_" + id.slice(5);
  return id;
}
// Day-level defaults derived from SLOTS when admin hasn't pinned an override.
//
// Derived dayClose must extend past last main end far enough to actually fit
// every student through speaking — otherwise a single-session day produces an
// empty grid (every cell falls inside the session's own main window). The
// extension is computed per MS session as:
//   needed = ceil(mainSeats / teachers) * speakingDuration + bufferMinutes
// then dayClose = max(session_end + needed) across MS sessions.
function normalizeDayConfig() {
  if (!Array.isArray(SLOTS) || !SLOTS.length) return;
  var sessions = SLOTS.slice().sort(function (a, b) {
    return toMin(a.label) - toMin(b.label);
  });
  var earliestStart = toMin(sessions[0].label);
  var lastEnd = 0;
  sessions.forEach(function (s) {
    var dur = Number(s.mainDuration) || MAIN_DURATION_DEFAULT;
    var end = toMin(s.label) + dur;
    if (end > lastEnd) lastEnd = end;
    // For MS sessions, also account for the time their students need AFTER
    // main ends for their speaking interview. Extension = speaking time +
    // buffer + one extra slot of slack to absorb 15-min grid alignment loss
    // between (mainEnd + buffer) and the next aligned grid boundary.
    if (s.speakingEnabled !== false && Number(s.teachers) > 0) {
      var teachers = Math.max(1, Number(s.teachers));
      var sdur = Number(s.speakingDuration) || SPEAK_DURATION_DEFAULT;
      var buf = s.bufferMinutes !== undefined ? Number(s.bufferMinutes) : SPEAKING_GAP_DEFAULT;
      var seats = Number(s.mainSeats) || 0;
      var needed = Math.ceil(seats / teachers) * sdur + buf + sdur;
      var sessionFire = toMin(s.label) + dur + needed;
      if (sessionFire > lastEnd) lastEnd = sessionFire;
    }
  });
  if (!dayConfig.dayStart) dayConfig.dayStart = toHHMM(earliestStart);
  if (!dayConfig.dayCloseOverride) {
    if (dayConfig.keep) lastEnd = Math.max(lastEnd, toMin(dayConfig.keep)); // the last talk somebody has booked
    dayConfig.dayClose = toHHMM(lastEnd);
  }
}
// Build the day-wide grid of 15-min speaking slots with blockedByMain[] per slot.
// Pure function — pass arguments rather than read globals so the admin preview
// can call it with a draft config.
function buildSpeakingGrid(sessions, dc) {
  sessions = sessions || SLOTS;
  dc = dc || dayConfig;
  if (!sessions.length) return [];
  // Only sessions with speakingEnabled=true contribute to the grid (capacity +
  // blocking). A session with speakingEnabled=false runs L+R only — its
  // students never see the grid, so it shouldn't consume teachers and its
  // main-exam time shouldn't block other speakers either.
  var msSessions = sessions.filter(function (s) {
    if (s.speakingEnabled === false) return false;
    return Number(s.teachers) > 0;
  });
  if (!msSessions.length) return [];
  // Effective speaking duration & teachers: take from the first MS session.
  // The admin UI enforces consistency across MS sessions.
  var dur = Number(msSessions[0].speakingDuration) || SPEAK_DURATION_DEFAULT;
  var teachers = Math.max(0, Number(msSessions[0].teachers) || 0);

  var sorted = msSessions.slice().sort(function (a, b) {
    return toMin(a.label) - toMin(b.label);
  });
  var earliestStart = toMin(sorted[0].label);
  var lastMainEnd = 0;
  sorted.forEach(function (s) {
    var d = Number(s.mainDuration) || MAIN_DURATION_DEFAULT;
    var e = toMin(s.label) + d;
    if (e > lastMainEnd) lastMainEnd = e;
  });

  var dayStart = dc.dayStart ? toMin(dc.dayStart) : earliestStart;
  var dayClose = dc.dayClose ? toMin(dc.dayClose) : lastMainEnd;
  if (dayClose <= dayStart) dayClose = dayStart + dur;

  var grid = [];
  for (var s = dayStart; s + dur <= dayClose; s += dur) {
    var slot = {
      start: s,
      end: s + dur,
      label: toHHMM(s),
      capacity: teachers,
      blockedByMain: [],
    };
    msSessions.forEach(function (sess) {
      var mDur = Number(sess.mainDuration) || MAIN_DURATION_DEFAULT;
      var buf = Number(sess.bufferMinutes) || 0;
      var mStart = toMin(sess.label) - buf;
      var mEnd = toMin(sess.label) + mDur + buf;
      // Overlap of [s, s+dur] and [mStart, mEnd]
      if (slot.start < mEnd && slot.end > mStart) {
        slot.blockedByMain.push(sess.id);
      }
    });
    slot.poolId = speakPoolId(slot.label);
    slot.available = slot.blockedByMain.length === 0 && slot.capacity > 0;
    grid.push(slot);
  }
  return grid;
}

// Slots valid for a student whose chosen main session is `mainId`.
function validSpeakingSlots(mainId, sessions, dc) {
  return buildSpeakingGrid(sessions, dc).filter(function (g) {
    return g.capacity > 0 && g.blockedByMain.indexOf(mainId) === -1;
  });
}

// Remaining seats for a speaking pool id (live seats map).
function speakPoolRemaining(poolId) {
  if (seats[poolId] !== undefined) return Number(seats[poolId]);
  // Default to capacity from current SLOTS config.
  return SLOTS.length ? Math.max(0, Number(SLOTS[0].teachers) || 0) : 0;
}

// Returns estimated schedule for a student. In the new flow speakTime is
// the explicitly chosen 15-min slot label; this helper just packages it
// alongside the session's main start time.
function calcSchedule(slotId, speakLabel) {
  var si = SLOTS.find(function (s) {
    return s.id === slotId;
  });
  if (!si) return null;
  return {
    mainTime: si.label,
    speakTime: speakLabel || null,
  };
}
function poolId(slotId, et) {
  // Legacy helper retained for the change-slot flow. With the new model the
  // main pool is just the slot id; speaking pools are addressed via speakPoolId.
  if (et === "speaking") return slotId + SPEAKING_SUFFIX;
  return slotId;
}
// A session is "MS" (Main + Speaking) iff its per-session toggle is on AND it
// has at least one teacher to interview. The global registration_mode setting
// has been retired in favor of this per-session flag.
function isMSSession(slotId) {
  var s = SLOTS.find(function (sl) {
    return sl.id === slotId;
  });
  if (!s) return false;
  if (s.speakingEnabled === false) return false;
  return Number(s.teachers) > 0;
}

// --- Input handlers ---
function attachNameHandler() {
  var el = document.getElementById("inp-name");
  if (!el || el.watched) return;
  el.watched = true;
  el.addEventListener("input", function () {
    var hasCyrillic = /[\u0400-\u04FF]/.test(el.value);
    var clean = el.value.replace(/[^a-zA-Z '\-]/g, "");
    if (el.value !== clean) el.value = clean;
    form.name = clean;
    delete errors.name;
    var errEl = document.getElementById("err-name");
    if (errEl) errEl.remove();
    el.classList.remove("error");
    // Show Cyrillic warning
    var hint = document.getElementById("name-cyrillic-hint");
    if (hasCyrillic) {
      if (!hint) {
        hint = document.createElement("div");
        hint.id = "name-cyrillic-hint";
        hint.style.cssText = "font-size:12px;color:#BA7517;margin-top:5px";
        hint.textContent =
          "Please use Latin letters only (e.g. Amir, not Амир)";
        el.parentNode.insertBefore(hint, el.nextSibling);
      }
    } else {
      if (hint) hint.remove();
    }
  });
}

function attachPhoneHandler() {
  var el = document.getElementById("inp-phone");
  if (!el || el.watched) return;
  el.watched = true;
  el.addEventListener("keydown", function (e) {
    if ([8, 9, 37, 38, 39, 40, 46, 35, 36].indexOf(e.keyCode) !== -1) return;
    if (e.ctrlKey || e.metaKey) return;
    if (e.key.length === 1 && !/\d/.test(e.key)) e.preventDefault();
  });
  el.addEventListener("input", function () {
    var digits = el.value.replace(/\D/g, "").slice(0, 9);
    var formatted = "";
    if (digits.length > 0) formatted = digits.slice(0, 2);
    if (digits.length > 2) formatted += "-" + digits.slice(2, 5);
    if (digits.length > 5) formatted += "-" + digits.slice(5, 7);
    if (digits.length > 7) formatted += "-" + digits.slice(7, 9);
    el.value = formatted;
    form.phone = formatted;
    delete errors.phone;
    var errEl = document.getElementById("err-phone");
    if (errEl) errEl.remove();
    el.classList.remove("error");
  });
}

// --- API ---
// Startup fetches retry a couple of times: the first request after a cold
// start (Telegram webview, mobile network) can fail before the Worker is warm.
async function fetchWithRetry(url, opts) {
  var delays = [400, 1000];
  for (var i = 0; ; i++) {
    try {
      return await fetch(url, opts);
    } catch (e) {
      if (i >= delays.length) throw e;
      await new Promise(function (r) { setTimeout(r, delays[i]); });
    }
  }
}

// Other people book too, on the website and in the bot: the numbers on screen follow.
async function followSeats(admin) {
  if (registrationMode === "regular" || document.hidden || (admin !== true && [1, 4, 6, 7].indexOf(step) === -1) || submitting && admin !== true) return;
  try {
    var res = await fetch(API + "?sheet=Seats", { cache: "no-store" });
    var rows = res.ok ? await res.json() : null;
    if (!Array.isArray(rows)) return;
    var before = JSON.stringify(seats);
    applySeatRows(rows);
    if (JSON.stringify(seats) === before || [1, 4, 6, 7].indexOf(step) === -1 || submitting) return; // the admin page draws itself
    if (form.speak && speakPoolRemaining(speakPoolId(form.speak)) <= 0) form.speak = null;
    var own = String((getRegistration() || {}).speakTime || "").replace(/ \(est\.\)$/, "").trim();
    if (newSpeakChoice && newSpeakChoice !== own && speakPoolRemaining(speakPoolId(newSpeakChoice)) <= 0) newSpeakChoice = null;
    if (newSlotChoice && step === 4 && seats[newSlotChoice] <= 0) newSlotChoice = null;
    render();
  } catch (e) {}
}
setInterval(followSeats, 15000);
document.addEventListener("visibilitychange", followSeats);

function applySeatRows(rows) {
  rows.forEach(function (row) {
    var rawId = row["Slot"] || row["slot"];
    if (!rawId) return;
    var rem =
      row["Remaining"] !== undefined ? row["Remaining"] : row["remaining"];
    // Map legacy ids to new namespace on read so old KV/Sheets data keeps working.
    var id = normalizeSlotId(rawId);
    var isMain = VALID_SLOT_IDS.indexOf(id) !== -1;
    var isSpeak = id.indexOf("speak_") === 0;
    // Legacy speaking pool rows (`slot_NNNN_speaking`) — fold into main remaining as
    // a sanity floor; the new flow doesn't use a per-session speaking pool.
    var isLegacySpeak =
      typeof rawId === "string" && rawId.indexOf(SPEAKING_SUFFIX) !== -1;
    if ((isMain || isSpeak) && rem !== undefined) {
      seats[id] = Math.max(0, Math.min(getMaxSeats(id), Number(rem)));
    } else if (isLegacySpeak && rem !== undefined) {
      seats[rawId] = Math.max(0, Number(rem));
    }
  });
}

// ---------- who is here ----------
// person: the account's own answer (name, phone, seats, tests). knowsPerson: the server could say.
var person = null, knowsPerson = false;
var personAsked = !window.Account ? Promise.resolve() : Account.info.then(function (i) {
  knowsPerson = i.ok === true;
  if (i.user) return Account.ask("me").then(function (r) { if (r.ok) person = r; else knowsPerson = false; });
}).catch(function () {});
// A seat needs an account, and the way to an account is Telegram; the server asks for it too.
// Only staff at the desk book without one. Seats of this test taken earlier stay open.
function needsTelegram() {
  var reg = getRegistration();
  return !person && !adminAuthenticated && (!reg || isStaleRegistration(reg)) && !isRegistrationClosed();
}
// The server did not know this browser: signed out on another device, or too long ago.
function askSignIn() {
  person = null;
  render();
  showToast("Please sign in with Telegram first. Then your seat is confirmed at once.", "info");
  if (window.Account) Account.signIn("/register");
}
function phoneDashes(p) { return String(p || "").replace(/\D/g, "").slice(-9).replace(/^(\d\d)(\d{3})(\d\d)(\d\d)$/, "$1-$2-$3-$4"); }
// The test time was changed, but a new speaking time was not chosen yet.
function lacksSpeaking(reg) {
  return !!reg && !reg.regular && !reg.speakTime && isMSSession(reg.slotId) && !isRegistrationClosed();
}
function seatToReg(s) {
  var slot = SLOTS.find(function (x) { return x.label === s.session || sheetTime(x.label) === s.session; });
  var reg = { name: s.name, phone: phoneDashes(s.phone), slotLabel: slot ? slot.label : s.session, school: s.school, candidateNumber: s.cn, linkToken: "", confirmed: s.confirmed, noSeat: s.noSeat || "" };
  if (slot) reg.slotId = slot.id;
  if (registrationMode === "regular") reg.regular = true;
  if (s.speak && reg.noSeat !== "session") { reg.speakTime = s.speak; reg.mainTime = reg.slotLabel; reg.examType = toMin(s.speak) < toMin(reg.slotLabel) ? "speaking" : "main"; }
  return reg;
}
// The seat belongs to the person, not to the browser it was booked in.
function adoptSeat() {
  if (!person || !person.seats.length) return;
  var kept = getRegistration();
  if (!kept || isStaleRegistration(kept)) return saveRegistration(seatToReg(person.seats[0]));
  // The test centre may have moved it since this browser saw it.
  var same = person.seats.find(function (s) { return s.cn === String(kept.candidateNumber || "").trim(); });
  if (same) saveRegistration(Object.assign(seatToReg(same), { linkToken: kept.linkToken || "", heldUntil: kept.heldUntil, instructions: kept.instructions }));
}
async function showSeat(cn) {
  var now = await Account.ask("me"); // it may have been changed in the bot meanwhile
  if (now.ok) person = now;
  var s = person && person.seats.find(function (x) { return x.cn === cn; });
  if (!s) return;
  saveRegistration(seatToReg(s));
  render();
}
// What the account knows already does not have to be typed again.
function fillFromAccount() {
  if (!person) return;
  var last = person.tests.find(function (t) { return t.name; });
  if (!form.name && last) form.name = last.name;
  if (!form.phone) form.phone = phoneDashes(person.phone);
}

async function loadSeats() {
  // Load session config FIRST so VALID_SLOT_IDS is correct before filtering seat rows
  await Promise.all([loadSessionConfig(), personAsked]);
  await loadDeadline();
  normalizeDayConfig();
  adoptSeat();
  fillFromAccount();

  // Regular mode skips the entire Seats infrastructure — no pools, no caps.
  if (registrationMode === "regular") {
    loadError = false;
    var existingReg = getRegistration();
    if (existingReg) {
      step = 3;
    } else {
      step = 2;
    }
    navStart();
    if (OPENED_ON_HISTORY) step = HISTORY_STEP;
    if (location.hash === "#/admin") step = 99;
    render();
    adminStart();
    navReady = true;
    return;
  }

  try {
    var res = await fetchWithRetry(API + "?sheet=Seats");
    if (!res.ok) throw new Error("Seats API error " + res.status);
    var rows = await res.json();
    if (!Array.isArray(rows))
      throw new Error("Unexpected response from Seats sheet");
    applySeatRows(rows);
    loadError = false;
  } catch (e) {
    loadError = true;
    loadErrorMsg = e.message || String(e);
  }

  // If already registered, verify if it is still valid or has been auto-cancelled
  var existing = getRegistration();
  if (existing) {
    var UZT_OFFSET_MS = 5 * 60 * 60 * 1000;
    var now = new Date();
    var nowUZT = new Date(now.getTime() + UZT_OFFSET_MS);
    var isOver = false;
    if (testDate) {
      var testDateUZT = new Date(testDate.getTime() + UZT_OFFSET_MS);
      isOver = (
        (nowUZT.getFullYear() > testDateUZT.getFullYear()) ||
        (nowUZT.getFullYear() === testDateUZT.getFullYear() && nowUZT.getMonth() > testDateUZT.getMonth()) ||
        (nowUZT.getFullYear() === testDateUZT.getFullYear() && nowUZT.getMonth() === testDateUZT.getMonth() && nowUZT.getDate() > testDateUZT.getDate())
      );
    }
    if (isOver) {
      clearRegistration();
      existing = null;
      step = 1;
    } else if (isStaleRegistration(existing) && !cycleNoticeDismissed()) {
      // Registered for an earlier test cycle — keep the details, ask for a
      // seat on the current date instead of locking the student out.
      staleReg = existing;
      step = 10;
    } else {
      // Test is not over, check if the registration actually exists in the database
      try {
        var cleanPhone = existing.phone.replace(/\D/g, "");
        var verifyPhone = "998" + cleanPhone;
        var verifyRes = await fetch(
          API + "/search?sheet=Registrations&Phone=" + encodeURIComponent(verifyPhone),
          { headers: registrationAuthHeaders() }
        );
        if (verifyRes.ok) {
          var verifyRows = await verifyRes.json();
          if (!Array.isArray(verifyRows) || verifyRows.length === 0) {
            // No row under this name. Staff may have corrected the name, so the candidate number
            // decides. A seat that is gone must never be shown as confirmed.
            if (await seatGone(existing)) {
              if (person && person.seats.length) { clearRegistration(); adoptSeat(); }
              else { existing.expired = true; saveRegistration(existing); }
            }
            step = 3;
          } else {
            // Update local storage with the latest data from server to keep them in sync
            var serverReg = verifyRows.find(function (r) {
              var rName = String(r.Name || r.name || "").trim().toLowerCase();
              var eName = String(existing.name || "").trim().toLowerCase();
              return rName === eName;
            }) || verifyRows[0];
            var matchedSlot = SLOTS.find(function (s) {
              return s.label === serverReg.Session || sheetTime(s.label) === serverReg.Session;
            });
            var updatedRegData = Object.assign({}, existing, {
              name: serverReg.Name || serverReg.name || existing.name,
              phone: existing.phone,
              slotId: matchedSlot ? matchedSlot.id : existing.slotId,
              slotLabel: serverReg.Session || existing.slotLabel,
              school: serverReg.School || serverReg.school || existing.school,
              candidateNumber: serverReg.CandidateNumber || serverReg.candidatenumber || existing.candidateNumber,
            });
            var serverEt = serverReg.ExamType || serverReg.examtype;
            if (serverEt) {
              updatedRegData.examType = String(serverEt).toLowerCase() === "speaking" ? "speaking" : "main";
            } else if (existing.examType) {
              updatedRegData.examType = existing.examType;
            }
            var serverSpeak = serverReg.SpeakingTime || serverReg.speakingtime;
            if (serverSpeak) updatedRegData.speakTime = serverSpeak; else delete updatedRegData.speakTime;
            updatedRegData.confirmed = serverReg.Confirmed === true; // it may wait for the bot again
            var serverMain = serverReg.MainTime || serverReg.maintime;
            if (serverMain) updatedRegData.mainTime = serverMain;

            delete updatedRegData.expired;
            saveRegistration(updatedRegData);
            existing = updatedRegData;
            step = 3;
          }
        } else {
          // If server fails (e.g. 500 error), keep local registration as fallback
          step = 3;
        }
      } catch (e) {
        // Network error, fallback to keeping local registration to be safe when offline
        step = 3;
      }
    }
  } else {
    step = 1;
  }
  if (step === 1 || step === 10) restoreDraft();
  navStart();
  if (OPENED_ON_HISTORY || location.hash === "#/history") step = HISTORY_STEP;
  if (location.hash === "#/admin") {
    step = 99;
    adminStatus = "";
  }
  render();
  adminStart();
  navReady = true;
}

async function addRegistration(payload) {
  var res = await fetch(API + "?sheet=Registrations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data: payload }),
  });
  if (!res.ok) {
    var errObj = {};
    try {
      errObj = await res.json();
    } catch (e) {}
    if (errObj.error === "SIGN_IN") throw new Error("SIGN_IN");
    if (errObj.error === "DUPLICATE_PHONE") throw new Error("DUPLICATE_PHONE");
    if (errObj.error === "SESSION_FULL") throw new Error("SESSION_FULL");
    if (errObj.error === "SPEAKING_SLOT_FULL") throw new Error("SPEAKING_SLOT_FULL");
    if (errObj.error === "SPEAKING_OVERLAPS_MAIN") throw new Error("SPEAKING_OVERLAPS_MAIN");
    throw new Error(errObj.message || errObj.error || ("API error " + res.status));
  }
  try {
    return await res.json();
  } catch (e) {
    return null;
  }
}

async function getLiveSeatCount(slotId) {
  // Use /search endpoint — named sheets require ?sheet= with search, not column/value
  var res = await fetch(
    API + "/search?sheet=Seats&Slot=" + encodeURIComponent(slotId),
  );
  if (!res.ok) throw new Error("Seat fetch error " + res.status);
  var rows = await res.json();
  // For speaking-grid pools we auto-provision on first use: missing row == full capacity.
  if (!Array.isArray(rows) || !rows.length) {
    if (typeof slotId === "string" && slotId.indexOf("speak_") === 0) {
      return getMaxSeats(slotId);
    }
    throw new Error("No seat row found for " + slotId);
  }
  var rem =
    rows[0]["Remaining"] !== undefined
      ? rows[0]["Remaining"]
      : rows[0]["remaining"];
  return Math.max(0, Math.min(getMaxSeats(slotId), Number(rem)));
}

async function updateSeat(slotId, delta) {
  // delta: -1 to decrement, +1 to return a seat
  var liveCount = await getLiveSeatCount(slotId);
  if (delta < 0 && liveCount <= 0) {
    throw new Error("Seat already taken");
  }
  var newVal = Math.max(0, Math.min(getMaxSeats(slotId), liveCount + delta));
  // Detect whether the row exists. If not (speaking-grid pools may be lazy),
  // POST a fresh row; otherwise PATCH.
  var rowExists = seats[slotId] !== undefined;
  if (!rowExists) {
    // Probe once more — getLiveSeatCount returned default for missing speak_* rows,
    // so we don't know definitively. Just try a POST and fall back to PATCH on conflict.
    var postRes = await fetch(API + "?sheet=Seats", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: { Slot: slotId, Remaining: newVal } }),
    });
    // Seat counts are recomputed by the Worker from the registrations; this
    // write is only a cache and needs admin rights, so a refusal is fine.
    if (!postRes.ok && postRes.status !== 409 && postRes.status !== 403) {
      throw new Error("Seat API error " + postRes.status);
    }
    seats[slotId] = newVal;
    return;
  }
  var res = await fetch(
    API + "/Slot/" + encodeURIComponent(slotId) + "?sheet=Seats",
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: { Remaining: newVal } }),
    },
  );
  if (!res.ok && res.status !== 403) throw new Error("Seat API error " + res.status);
  seats[slotId] = newVal;
}

async function restoreOldSeat(slotId) {
  // Fetch live value from sheet before restoring — avoids stale local memory bug
  var liveCount = await getLiveSeatCount(slotId);
  var newVal = Math.min(getMaxSeats(slotId), liveCount + 1);
  var res = await fetch(
    API + "/Slot/" + encodeURIComponent(slotId) + "?sheet=Seats",
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: { Remaining: newVal } }),
    },
  );
  if (!res.ok && res.status !== 403) throw new Error("Seat restore error " + res.status);
  seats[slotId] = newVal;
}

// The name on the row proves to the Worker that this device owns it: a phone
// number alone must not let anyone rewrite a registration.
function registrationAuthHeaders() {
  var reg = getRegistration();
  var name = (reg && reg.name) || (typeof form !== "undefined" && form.name) || "";
  var headers = { "Content-Type": "application/json" };
  if (String(name).trim()) headers["X-Candidate-Name"] = String(name).trim();
  if (reg && reg.candidateNumber) headers["X-Candidate-Number"] = String(reg.candidateNumber).trim();
  return headers;
}

// Generic PATCH for any fields on a registration row matched by phone
async function updateRegistrationRecord(phone, fields) {
  var res = await fetch(
    API + "/Phone/" + phonePathSeg(phone) + "?sheet=Registrations",
    {
      method: "PATCH",
      headers: registrationAuthHeaders(),
      body: JSON.stringify({ data: fields }),
    },
  );
  if (!res.ok) throw new Error("Update record error " + res.status);
}

// A phone can hold only one registration. Releasing the row from an earlier test
// is what lets a returning candidate book the current one.
async function releaseOldRegistration(phone) {
  var clean = String(phone || "").replace(/\D/g, "").slice(-9);
  if (!clean) throw new Error("Missing phone number");
  var res = await fetch(
    API + "/Phone/" + encodeURIComponent("998" + clean) + "?sheet=Registrations",
    {
      method: "DELETE",
      headers: {
        "X-Candidate-Name": String(getRegistration().name || form.name || ""),
      },
    },
  );
  if (!res.ok) throw new Error("Release error " + res.status);
}

function samePhone(a, b) {
  var x = String(a || "").replace(/\D/g, "").slice(-9);
  var y = String(b || "").replace(/\D/g, "").slice(-9);
  return !!x && x === y;
}

// The browser already knows this device's registration is from an older test,
// so the same person can be moved to the new test without another question.
async function tryAutoRenewal() {
  if (renewalAttempted) return false;
  if (!staleReg || !samePhone(staleReg.phone, form.phone)) return false;
  renewalAttempted = true;
  try {
    await releaseOldRegistration(form.phone);
    await submitForm();
    return true;
  } catch (e) {
    renewalAttempted = false;
    return false;
  }
}

function offerRenewal() {
  var anchor = document.querySelector(".btn-primary");
  if (!anchor || !anchor.parentNode) return;
  var old = document.getElementById("renewal-offer");
  if (old) old.remove();
  var box = document.createElement("div");
  box.id = "renewal-offer";
  box.className = "renewal-offer";
  box.innerHTML =
    "<p><strong>This number is already registered.</strong> If that earlier registration was yours and its test has passed, move it to this test.</p>" +
    '<button type="button" class="btn-secondary" onclick="confirmRenewal()">Use this number for this test</button>';
  anchor.parentNode.insertBefore(box, anchor);
}

async function confirmRenewal() {
  var box = document.getElementById("renewal-offer");
  if (box) box.remove();
  renewalAttempted = true;
  try {
    await releaseOldRegistration(form.phone);
    await submitForm();
  } catch (e) {
    renewalAttempted = false;
    alert("Could not update the earlier registration: " + e.message);
  }
}

// New model assigns explicit speaking times at registration, so there's no
// queue to recompute after a cancellation. This is a no-op shim that keeps
// the old call sites working.
async function recalculateSpeakingTimes(slotId) { /* no-op in new model */ }

// --- Helpers ---
function readFormFromDOM() {
  var nameEl = document.getElementById("inp-name");
  var phoneEl = document.getElementById("inp-phone");
  if (nameEl) form.name = nameEl.value;
  if (phoneEl) form.phone = phoneEl.value;
}
function barColor(r, max) {
  var m = max || MAX;
  return r === 0
    ? "#e05a5a"
    : r <= Math.max(1, Math.ceil(m * 0.2))
      ? "#e0943a"
      : "#3dbd8b";
}
function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
// Escape for inline JS strings inside onclick attributes
function scr(s) {
  return String(s)
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/"/g, '\\"');
}
// Append " (est.)" so Google Sheets treats the value as plain text, not a time decimal
function sheetTime(t) {
  return t ? t + " (est.)" : "";
}
// Times come back from the sheet with the " (est.)" marker; the UI adds its own.
function plainTime(t) {
  return String(t || "").replace(/\s*\(est\.\)\s*$/i, "").trim();
}
// encodeURIComponent encodes '+' as '%2B' — SheetDB URL-path matching won't decode that,
// so phone lookups silently find nothing. Keep '+' as a literal in path segments.
function phonePathSeg(phone) {
  return encodeURIComponent(phone).replace(/%2B/gi, "+");
}
// --- Helpers for Daylight Theme ---
function getDoorsOpenTime(label) {
  var parts = label.split(":");
  if (parts.length === 2) {
    var h = parseInt(parts[0], 10), m = parseInt(parts[1], 10) - 15;
    if (m < 0) {
      m += 60;
      h -= 1;
    }
    if (h < 0) {
      h += 24;
    }
    var hStr = h < 10 ? "0" + h : h;
    var mStr = m < 10 ? "0" + m : m;
    return "Doors open at " + hStr + ":" + mStr;
  }
  return "";
}



// Shown just above the reserve button: this form does not finish a
// registration, so the mandatory bot step is announced before the student
// commits instead of surprising them on the next screen.
function tgNextStepNote() {
  if (person) return '<p class="next-step-note">Your seat is confirmed at once. We remind you in Telegram the evening before.</p>';
  return '<p class="next-step-note">This holds your seat. To keep it, press <strong>Start</strong> in our Telegram bot on the next screen.</p>';
}

// --- Render functions ---
// The first screen for a newcomer: the test, and one button.
function renderTelegramFirst() {
  var rows = registrationMode === "regular" ? "" : SLOTS.map(function (s) {
    var max = getMaxSeats(s.id), rem = seats[s.id] !== undefined ? Number(seats[s.id]) : max;
    return "<li><b>" + esc(s.label) + " to " + toHHMM(toMin(s.label) + (Number(s.mainDuration) || MAIN_DURATION_DEFAULT)) + "</b><span>" + (rem > 0 ? rem + (rem === 1 ? " seat" : " seats") + " free" : "Full") + "</span></li>";
  }).join("");
  return '<section class="tg-first"><ol><li><b>Connect your Telegram</b><span>Press Start in our bot, then come back here.</span></li>' +
    "<li><b>Choose your time</b><span>" + (registrationMode === "regular" ? "And write your name." : "For the test and for Speaking.") + "</span></li>" +
    "<li><b>Your seat is confirmed</b><span>Reminders and results come to Telegram and to this site.</span></li></ol>" +
    '<div class="actions"><button type="button" class="btn-primary" data-signin="/register">Continue with Telegram</button></div>' +
    (rows ? '<h2>Sessions on this day</h2><ul class="tg-times">' + rows + "</ul>" : "") + "</section>";
}
function cycleNoticeDismissed() {
  try {
    return sessionStorage.getItem("cycleNoticeDismissed") === currentCycleId();
  } catch (e) {
    return false;
  }
}
function dismissCycleNotice() {
  try {
    sessionStorage.setItem("cycleNoticeDismissed", currentCycleId() || "1");
  } catch (e) {}
  staleReg = null;
  step = 3;
  render();
}
function adoptStaleRegistration() {
  var reg = staleReg || getRegistration();
  if (reg) {
    form.name = reg.name || "";
    form.phone = (reg.phone || "").replace(/^\+?998/, "");
    form.school = reg.school || form.school;
  }
  form.slot = null;
  form.speak = null;
  staleReg = null;
  step = registrationMode === "regular" ? 2 : 1;
  render();
}
function renderCycleNotice() {
  var reg = staleReg || getRegistration();
  var oldDate = "";
  var oldLabel = reg && reg.slotLabel ? esc(plainTime(reg.slotLabel)) : "";
  if (reg && reg.cycleId) {
    var parts = String(reg.cycleId).match(/(\d{4})-(\d{2})-(\d{2})/);
    if (parts) {
      oldDate = new Date(parts[1] + "-" + parts[2] + "-" + parts[3] + "T12:00:00Z").toLocaleDateString("en-GB", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      });
    }
  }
  return (
    '<div class="cycle-panel">' +
      '<p class="cycle-panel-body">' +
        (oldDate
          ? "Your registration was for the " + esc(oldDate) + " test. "
          : "Your saved registration belongs to an earlier test. ") +
        "Your name and phone carry over — choose a seat for <strong>" +
        esc(formatTestDate(testDate)) + "</strong> and you are registered again." +
      "</p>" +
      (reg
        ? '<dl class="cycle-facts">' +
            '<div><dt>Name</dt><dd>' + esc(reg.name || "—") + "</dd></div>" +
            '<div><dt>Phone</dt><dd>+998 ' + esc((reg.phone || "").replace(/^\+?998/, "")) + "</dd></div>" +
            '<div><dt>School</dt><dd>' + esc(reg.school || "—") + "</dd></div>" +
            (oldLabel ? '<div><dt>Previous seat</dt><dd>' + oldLabel + " (retired)</dd></div>" : "") +
          "</dl>"
        : "") +
      '<div class="cycle-actions">' +
        '<button type="button" class="btn-primary" onclick="adoptStaleRegistration()">Register for the new test</button>' +
        '<button type="button" class="btn-secondary" onclick="dismissCycleNotice()">Keep my old details for now</button>' +
      "</div>" +
      '<p class="cycle-note">Nothing is deleted. If you do not register, your saved details stay on this device.</p>' +
    "</div>"
  );
}

function renderStep1() {
  // Deadline enforcement
  if (isRegistrationClosed()) {
    return (
      '<div class="deadline-banner">' +
      "<strong>Registration is closed.</strong><br>" +
      "The deadline was " +
      formatDeadline(deadline) +
      "." +
      "</div>"
    );
  }
  var errBanner = loadError
    ? '<div class="err-banner">Could not load seat data — ' +
      esc(loadErrorMsg || "please refresh the page") +
      '. <a href="javascript:location.reload()" style="color:inherit;text-decoration:underline">Refresh</a></div>'
    : "";
  // Countdown banner if deadline is within 24 hours
  var countdownHtml = "";
  if (deadline) {
    var msLeft = deadline - new Date();
    if (msLeft > 0 && msLeft < COUNTDOWN_THRESHOLD_MS) {
      var hLeft = Math.floor(msLeft / MS_PER_HOUR);
      var mLeft = Math.floor((msLeft % MS_PER_HOUR) / MS_PER_MINUTE);
      var sLeft = Math.floor((msLeft % MS_PER_MINUTE) / 1000);
      var timeStr =
        hLeft > 0
          ? hLeft + "h " + mLeft + "m"
          : mLeft > 0
            ? mLeft + "m " + sLeft + "s"
            : sLeft + "s";
      countdownHtml =
        '<div class="countdown-banner">Registration closes in <strong>' +
        timeStr +
        "</strong> (" +
        formatDeadline(deadline) +
        ")</div>";
    }
  }
  
  
  var cards = SLOTS.map(function (s) {
    return sessionCard(s, form.slot === s.id, false, "selectSlot");
  }).join("");

  var canNext = form.slot && (seats[form.slot] === undefined || seats[form.slot] > 0);
  return (
    countdownHtml +
    errBanner +
    '<div class="time-grid">' +
    cards +
    "</div>" +
    '<div class="actions"><button class="btn-primary" onclick="goNext()" ' + (canNext ? "" : "disabled") + ">" +
    (form.slot ? "Continue" : "Choose a time") + "</button></div>" +
    (errors.slot
      ? '<div class="error-msg" style="text-align:center;margin-top:8px">' +
        errors.slot +
        "</div>"
      : "")
  );
}

// A session to choose: when, what, and its seats, each one drawn.
function sessionCard(s, selected, mine, action) {
  var max = getMaxSeats(s.id), rem = seats[s.id] !== undefined ? Number(seats[s.id]) : max;
  var full = rem <= 0 && !mine, few = !full && rem <= Math.max(1, Math.ceil(max * 0.2));
  var end = toHHMM(toMin(s.label) + (Number(s.mainDuration) || MAIN_DURATION_DEFAULT));
  var dots = "";
  for (var i = 0; i < Math.min(max, 60); i++) dots += '<i class="' + (i < max - rem ? "taken" : "") + '"></i>';
  return (
    '<div class="time-card' + (full ? " full" : "") + (selected ? " selected" : "") + (mine ? " mine" : "") + (few ? " few" : "") +
    '" data-key="' + esc(s.id) + '" data-slot="' + esc(s.id) + '"' + (full || mine ? "" : " onclick=\"" + action + "('" + esc(s.id) + "')\"") + ">" +
    '<div class="tc-time">' + esc(s.label) + "<small>to " + end + "</small></div>" +
    '<div class="tc-what"><strong>' + (isMSSession(s.id) ? "Full test with speaking" : "Listening and Reading only") + "</strong>" +
    "<span>" + getDoorsOpenTime(s.label) + "</span></div>" +
    '<div class="tc-seats"><span>' + (mine ? "Your session" : full ? "Full" : "<b>" + rem + "</b> " + (few ? "left" : "free")) + '</span><div class="seats" aria-hidden="true">' + dots + "</div></div>" +
    "</div>"
  );
}

// Speaking times, before and after the test.
function speakTimes(si, chosen, current, action, moving) { // moving: the time the student has now may be kept
  var mainStart = toMin(si.label), before = "", after = "", open = false;
  buildSpeakingGrid(SLOTS, dayConfig).forEach(function (g) {
    if (g.blockedByMain.indexOf(si.id) !== -1) return; // it would overlap this candidate's test
    var rem = seats[g.poolId] !== undefined ? Number(seats[g.poolId]) : g.capacity, mine = g.label === current;
    var off = g.capacity <= 0 || (mine ? !moving : rem <= 0);
    if (!off) open = true;
    var cell = '<div class="speak-cell' + (off ? " disabled" : "") + (mine ? " mine" : rem <= 0 ? " full" : "") + (chosen === g.label ? " selected" : "") +
      '" data-key="' + g.label + '" data-speak="' + g.label + '"' + (off ? "" : " onclick=\"" + action + "('" + g.label + "')\"") + ' aria-label="' + g.label + ", " + (mine ? "your time" : off ? "full" : rem + " free") + '">' +
      '<span class="speak-time">' + g.label + '</span><span class="seats" aria-hidden="true">' + (mine ? "Yours" : off ? "Full" : rem === 1 && g.capacity > 1 ? "1 left" : "") + "</span></div>";
    if (toMin(g.label) < mainStart) before += cell; else after += cell;
  });
  var group = function (title, cells) { return cells ? '<h2 class="speak-head">' + title + '</h2><div class="speak-grid">' + cells + "</div>" : ""; };
  return { open: open, html: group("Before your test", before) + group("After your test", after) };
}

// --- Render step 6: speaking-time grid ---
function renderSpeakingGrid() {
  var si = SLOTS.find(function (s) {
    return s.id === form.slot;
  });
  if (!si) {
    step = 1;
    return renderStep1();
  }
  var times = speakTimes(si, form.speak, null, "selectSpeak");
  return (
    '<div class="selected-slot-recap"><div class="recap-time">Test at ' + esc(si.label) + '</div><span class="recap-change" onclick="goBackToStep1()">Change</span></div>' +
    times.html +
    (times.open
      ? ""
      : '<div class="err-banner" role="status">No speaking times are left for this session. Go back and choose another session, or ask the desk to add an assessor.</div>') +
    '<div class="actions"><button class="btn-primary" onclick="goSpeakNext()" ' + (form.speak ? "" : "disabled") + '>' + (form.speak ? "Continue with " + esc(form.speak) : "Choose a time") + '</button>' +
    '<button class="btn-secondary" onclick="goBackToStep1()">Back</button></div>'
  );
}

// --- Render step 5: exam type selection (legacy — kept for old data) ---
function renderExamType() {
  var si = SLOTS.find(function (s) {
    return s.id === form.slot;
  });
  if (!si) {
    step = 1;
    return renderStep1();
  }
  var mp = form.slot,
    sp = form.slot + SPEAKING_SUFFIX;
  var mr = seats[mp] !== undefined ? Number(seats[mp]) : 0;
  var sr = seats[sp] !== undefined ? Number(seats[sp]) : 0;
  var mm = getMaxSeats(mp),
    sm2 = getMaxSeats(sp);
  var mut = Math.max(1, Math.ceil(mm * 0.2));
  var sut = Math.max(1, Math.ceil(sm2 * 0.2));
  function sLabel(r, max, ut, cls) {
    if (r === 0) return '<div class="ec-seats fs">Full</div>';
    if (r <= ut)
      return (
        '<div class="ec-seats ' +
        cls +
        '">' +
        r +
        " seat" +
        (r === 1 ? "" : "s") +
        " left</div>"
      );
    return (
      '<div class="ec-seats ' + cls + '">' + r + " / " + max + " seats</div>"
    );
  }
  var mcOc = mr > 0 ? "onclick=\"selectET('main')\"" : "";
  var scOc = sr > 0 ? "onclick=\"selectET('speaking')\"" : "";
  var mc =
    '<div class="exam-card' +
    (mr === 0 ? " ec-full" : examType === "main" ? " ec-main" : "") +
    '" ' +
    mcOc +
    ">" +
    '<div class="ec-icon">&#x1F4BB;</div>' +
    '<div class="ec-name">Main Exam</div>' +
    '<div class="ec-desc">Listening + Reading + Writing<br>~150 min, then speaking</div>' +
    sLabel(mr, mm, mut, "ms") +
    "</div>";
  var sc =
    '<div class="exam-card' +
    (sr === 0 ? " ec-full" : examType === "speaking" ? " ec-speaking" : "") +
    '" ' +
    scOc +
    ">" +
    '<div class="ec-icon">&#x1F3A4;</div>' +
    '<div class="ec-name">Speaking First</div>' +
    '<div class="ec-desc">Speaking assessment first,<br>then main exam</div>' +
    sLabel(sr, sm2, sut, "ss") +
    "</div>";
  var canCont = examType && (examType === "main" ? mr > 0 : sr > 0);
  return (
    '<div class="section-label">Choose exam type — ' +
    esc(si.label) +
    "</div>" +
    '<div class="exam-grid">' +
    mc +
    sc +
    "</div>" +
    '<button class="btn-primary" onclick="goToDetails()" ' +
    (canCont ? "" : "disabled") +
    ">Continue</button>" +
    '<button class="btn-secondary" onclick="goBackToStep1()">Back</button>'
  );
}

// Format a stored regular_arrival_at ISO into "HH:MM" or "" if unset/invalid.
function regularArrivalHHMM() {
  if (!regularConfig.arrivalAt) return "";
  var d = new Date(regularConfig.arrivalAt);
  if (isNaN(d.getTime())) return "";
  var h = d.getHours(), m = d.getMinutes();
  return (h < 10 ? "0" : "") + h + ":" + (m < 10 ? "0" : "") + m;
}
function regularArrivalFull() {
  if (!regularConfig.arrivalAt) return "";
  var d = new Date(regularConfig.arrivalAt);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleString("en-GB", {
    weekday: "short", day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  });
}

function renderStep2() {
  // Regular mode — no session was chosen; show arrival pill + instructions.
  if (registrationMode === "regular") {
    var arrivalDisp = regularArrivalFull();
    var instr = regularConfig.instructions || "";
    var deadlineBanner = "";
    if (isRegistrationClosed()) {
      return (
        '<div class="deadline-banner">' +
        "<strong>Registration is closed.</strong><br>" +
        "The deadline was " + formatDeadline(deadline) + "." +
        "</div>"
      );
    }
    var ajSel = form.school === "adam_johns";
    var otSel = form.school === "other";
    var recapHtml = '<div class="selected-slot-recap"><div class="recap-time">' + (arrivalDisp ? "Come at " + esc(arrivalDisp) : "The time will be announced") + "</div></div>";
    var instructionsHtml = instr
      ? '<div class="sched-box"><div class="sched-title">Instructions</div><div style="font-size:13px;line-height:1.5;white-space:pre-wrap">' + esc(instr) + '</div></div>'
      : '';
    return (
      recapHtml +
      instructionsHtml +
      '<div class="field-group"><label class="field-label" for="inp-name">Full name <small>in Latin letters, as in your passport</small></label>' +
      '<input id="inp-name" class="field-input ' + (errors.name ? "error error-shake" : "") + '" type="text" value="' + esc(form.name) + '" placeholder="e.g. Amir Karimov" maxlength="80" autocomplete="name" />' +
      (errors.name ? '<div class="error-msg" id="err-name">' + errors.name + "</div>" : "") +
      "</div>" +
      '<div class="field-group"><label class="field-label" for="inp-phone">Phone number</label>' +
      '<div class="phone-wrap"><div class="phone-prefix">+998</div>' +
      '<input id="inp-phone" class="field-input ' + (errors.phone ? "error error-shake" : "") + '" type="tel" value="' + esc(form.phone) + '" placeholder="90-999-99-99" maxlength="12" style="flex:1" autocomplete="tel" /></div>' +
      (errors.phone ? '<div class="error-msg" id="err-phone">' + errors.phone + "</div>" : "") +
      "</div>" +
      '<div class="field-group"><div class="field-label">Where do you study?</div>' +
      '<div class="radio-group">' +
      '<div class="radio-card ' + (ajSel ? "selected" : "") + '" data-val="adam_johns" onclick="setSchool(\'adam_johns\')"><div class="radio-circle ' + (ajSel ? "on" : "") + '"></div><span class="radio-text">Adam &amp; John\'s</span></div>' +
      '<div class="radio-card ' + (otSel ? "selected" : "") + '" data-val="other" onclick="setSchool(\'other\')"><div class="radio-circle ' + (otSel ? "on" : "") + '"></div><span class="radio-text">Other school</span></div>' +
      "</div>" +
      (errors.school ? '<div class="error-msg" id="err-school">' + errors.school + "</div>" : "") +
      "</div>" +
      tgNextStepNote() +
      '<div class="actions"><button class="btn-primary" onclick="submitForm()" ' + (submitting ? "disabled" : "") + ">" +
      (submitting ? "Reserving…" : "Reserve my seat") +
      "</button></div>"
    );
  }

  var slotInfo = SLOTS.find(function (s) {
    return s.id === form.slot;
  });
  // Guard: if slot is invalid redirect to step 1 instead of crashing
  if (!slotInfo) {
    step = 1;
    errors = {};
    return renderStep1();
  }
  var ajSel = form.school === "adam_johns";
  var otSel = form.school === "other";
  return (
    '<div class="selected-slot-recap"><div class="recap-time">Test at ' + esc(slotInfo.label) +
    (isMSSession(form.slot) && form.speak ? ", speaking at " + esc(form.speak) : "") +
    '</div><span class="recap-change" onclick="goBack()">Change</span></div>' +
    '<div class="field-group"><label class="field-label" for="inp-name">Full name <small>in Latin letters, as in your passport</small></label>' +
    '<input id="inp-name" class="field-input ' +
    (errors.name ? "error error-shake" : "") +
    '" type="text" value="' +
    esc(form.name) +
    '" placeholder="e.g. Amir Karimov" maxlength="80" autocomplete="name" />' +
    (errors.name
      ? '<div class="error-msg" id="err-name">' + errors.name + "</div>"
      : "") +
    "</div>" +
    '<div class="field-group"><label class="field-label" for="inp-phone">Phone number</label>' +
    '<div class="phone-wrap"><div class="phone-prefix">+998</div>' +
    '<input id="inp-phone" class="field-input ' +
    (errors.phone ? "error error-shake" : "") +
    '" type="tel" value="' +
    esc(form.phone) +
    '" placeholder="90-999-99-99" maxlength="12" style="flex:1" autocomplete="tel" /></div>' +
    (errors.phone
      ? '<div class="error-msg" id="err-phone">' + errors.phone + "</div>"
      : "") +
    "</div>" +
    '<div class="field-group"><div class="field-label">Where do you study?</div>' +
    '<div class="radio-group">' +
    '<div class="radio-card ' +
    (ajSel ? "selected" : "") +
    '" data-val="adam_johns" onclick="setSchool(\'adam_johns\')"><div class="radio-circle ' +
    (ajSel ? "on" : "") +
    '"></div><span class="radio-text">Adam &amp; John\'s</span></div>' +
    '<div class="radio-card ' +
    (otSel ? "selected" : "") +
    '" data-val="other" onclick="setSchool(\'other\')"><div class="radio-circle ' +
    (otSel ? "on" : "") +
    '"></div><span class="radio-text">Other school</span></div>' +
    "</div>" +
    (errors.school
      ? '<div class="error-msg" id="err-school">' + errors.school + "</div>"
      : "") +
    "</div>" +
    tgNextStepNote() +
    '<div class="actions"><button class="btn-primary" onclick="submitForm()" ' +
    (submitting ? "disabled" : "") +
    ">" +
    (submitting ? "Reserving\u2026" : "Reserve my seat") +
    "</button>" +
    '<button class="btn-secondary" onclick="goBack()">Back</button></div>'
  );
}

var tgStatusTimer = null;
var tgStatusTries = 0;

function stopTgStatusPolling() {
  if (tgStatusTimer) {
    clearInterval(tgStatusTimer);
    tgStatusTimer = null;
  }
  tgStatusTries = 0;
}

// Signed in already: the bot knows this person, so the seat is confirmed without another trip.
var tgStatusNow = null, claimed = {};
function claimWithAccount(reg) {
  if (!window.Account || !reg.linkToken || claimed[reg.linkToken]) return Promise.resolve();
  claimed[reg.linkToken] = true;
  return Account.info.then(function (i) { return i.user ? Account.ask("claim", { token: reg.linkToken }) : null; }).catch(function () {});
}
// Signed in: the seat is confirmed before the ticket is shown, no second trip to the bot.
async function confirmSignedIn(reg) {
  if (!person || reg.confirmed) return;
  var r = await claimWithAccount(reg);
  if (r && r.ok) { reg.confirmed = true; saveRegistration(reg); }
}
// The button in the bot opened the site in another tab: this one follows at once.
document.addEventListener("account-in", function () { if (tgStatusTimer && tgStatusNow) tgStatusNow(); });

// Poll the Worker while the candidate confirms in Telegram. The server's
// Confirmed flag is the only proof that registration finished.
function startTgStatusPolling(reg) {
  if (tgStatusTimer) return;
  var cn = String(reg.candidateNumber || "").trim();
  var phone = String(reg.phone || "").replace(/\D/g, "");
  if (!cn || !phone) return;
  tgStatusTries = 0;
  var tick = async function () {
    if (tgStatusTries >= 100) { stopTgStatusPolling(); return; }
    tgStatusTries++;
    try {
      var res = await fetch(
        API + "/telegram-status?Phone=" + encodeURIComponent(phone) + "&cn=" + encodeURIComponent(cn),
      );
      if (!res.ok) return;
      var data = await res.json();
      var cur = getRegistration();
      if (!cur || String(cur.candidateNumber || "").trim() !== cn) {
        stopTgStatusPolling();
        return;
      }
      // No such row any more: the bot hold expired and the server removed it,
      // so this is not a registration and the page must say so.
      if (data && data.ok === true && !String(data.candidateNumber || "").trim()) {
        cur.expired = true;
        saveRegistration(cur);
        stopTgStatusPolling();
        render();
        return;
      }
      var nowConfirmed = data && data.confirmed === true;
      if (nowConfirmed === (cur.confirmed === true)) return;
      cur.confirmed = nowConfirmed;
      saveRegistration(cur);
      if (nowConfirmed) { stopTgStatusPolling(); if (window.Account) Account.closeTelegram(); }
      render();
    } catch (e) {}
  };
  tgStatusTimer = setInterval(tick, 4000);
  tgStatusNow = tick;
  claimWithAccount(reg).then(tick);
}

function renderManage() {
  var reg = getRegistration();
  if (!reg) {
    step = 1;
    return renderStep1();
  }
  var slotLabel = plainTime(reg.slotLabel);
  var speakTime = plainTime(reg.speakTime);
  var mainTime = plainTime(reg.mainTime);
  // The private link code proves this chat belongs to this registration; a
  // phone-number link could be opened by anyone who knows the number.
  var tgLink = reg.linkToken
    ? 'https://t.me/ajmockbot?start=' + encodeURIComponent(reg.linkToken)
    : 'https://t.me/ajmockbot?start=status';
  // A registration finishes only once the bot link is made (server keeps
  // Confirmed=false until then), so the screen says so and waits for it.
  var pending = reg.confirmed !== true && reg.expired !== true;
  if (reg.expired === true) {
    stopTgStatusPolling();
    return (
      '<div class="success-screen">' +
      '<div class="success-icon" style="background:#fef3c7;color:#92400e">!</div>' +
      '<div class="manage-title">You have no seat now</div>' +
      '<div class="manage-sub">' + (reg.confirmed === true
        ? "The seat of candidate " + esc(reg.candidateNumber || "") + " was cancelled, in the bot or by the staff."
        : "The seat of candidate " + esc(reg.candidateNumber || "") + " was held for 45 minutes and not confirmed in Telegram.") +
      ' If you still want to take the test, choose a time again.</div>' +
      '<button class="btn btn-primary" type="button" onclick="startOverFromExpired()">Choose a time</button>' +
      '</div>'
    );
  }
  if (reg.noSeat === "session") {
    stopTgStatusPolling();
    return '<div class="success-screen"><div class="success-icon" style="background:#fef3c7;color:#92400e">!</div><div class="manage-title">We are sorry: you have no seat now</div>' +
      '<div class="manage-sub">The test centre had to cancel the ' + esc(slotLabel) + " session of " + esc(reg.name) + ", and the other sessions are full. If a seat becomes free, we give it to you and write to you in Telegram.</div></div>";
  }
  if (pending) startTgStatusPolling(reg);
  else stopTgStatusPolling();
  var cnText = String(reg.candidateNumber || reg.CandidateNumber || reg.candidatenumber || "");
  var held = pending && reg.heldUntil > Date.now() ? new Date(reg.heldUntil).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "";
  var row = function (label, value) { return value ? "<div><dt>" + label + "</dt><dd>" + value + "</dd></div>" : ""; };
  var others = person && person.seats.length > 1 ? '<div class="whose" role="group" aria-label="Whose seat">' + person.seats.map(function (s) {
    return '<button type="button" aria-pressed="' + (s.cn === cnText) + '" onclick="showSeat(\'' + esc(s.cn) + '\')">' + esc(s.name) + "</button>";
  }).join("") + "</div>" : "";
  return (
    '<div class="success-screen">' + others +
    (!pending && lacksSpeaking(reg) ? '<div class="actions"><button type="button" class="btn-primary" onclick="goChangeSpeakSlot()">Choose your speaking time</button></div>' : "") +
    '<section class="ticket' + (pending ? " held" : " sure") + '" aria-label="Your seat">' +
      '<div class="ticket-main"><p>Candidate number</p><div class="ticket-no" aria-label="' + esc(cnText) + '">' +
      cnText.split("").map(function (d, i) { return '<span style="--n:' + i + '">' + esc(d) + "</span>"; }).join("") + "</div>" +
      "<strong>" + esc(reg.name) + "</strong></div>" +
      '<div class="ticket-stamp" role="status">' + (pending
        ? "<span>Held" + (held ? " <br>until " + held : "") + "</span>"
        : '<svg viewBox="0 0 48 48" fill="none" aria-hidden="true"><circle cx="24" cy="24" r="21"/><path d="M14 25l7 7 14-16"/></svg><span>Confirmed</span>') + "</div>" +
      "<dl>" +
        row(reg.regular ? "Arrival" : "Test", esc(slotLabel)) + row("Speaking", reg.noSeat ? "No free time yet, we write to you" : esc(speakTime)) +
        '<div class="wide"><dt>Where</dt><dd><a href="https://maps.app.goo.gl/TTibuZHDg4HzDf4E8" target="_blank" rel="noopener">24th School Branch, open the map</a></dd></div>' +
        '<div class="wide"><dt>Phone</dt><dd>+998 ' + esc(reg.phone) + "</dd></div>" +
        (reg.regular && (reg.instructions || regularConfig.instructions) ? '<div class="wide"><dt>Instructions</dt><dd>' + esc(reg.instructions || regularConfig.instructions) + "</dd></div>" : "") +
      "</dl>" +
    "</section>" +
    (pending
      ? '<div class="actions"><a class="btn-primary tg-required-btn" data-telegram href="' + tgLink + '" target="_blank" rel="noopener">Confirm in Telegram</a></div>' +
        '<p class="tg-pending" role="status"><span class="tg-pending-dot" aria-hidden="true"></span>Press <strong>Start</strong> in the bot, then <strong>Back to the website</strong>. The Telegram tab closes by itself.</p>'
      : "") +
    (pending || person
      ? "" // whoever is signed in has the bot already
      : '<div class="tg-card">' +
        '<div class="tg-card-copy">' +
        '<div class="tg-card-title">Reminders and results come in Telegram</div>' +
        '<div class="tg-card-sub">We write the evening before your test</div>' +
        '</div>' +
        '<a class="tg-card-link" href="' + tgLink + '" target="_blank" rel="noopener">Open bot</a>' +
        '</div>') +
    '<div class="manage-acts">' +
    (reg.regular || !reg.speakTime
      ? ""
      : isRegistrationClosed()
        ? ""
        : '<button class="btn-secondary" onclick="goChangeSpeakSlot()" ' +
          (submitting ? "disabled" : "") +
          ">Change speaking</button>") +
    (reg.regular
      ? "" // Regular mode has no session-picking → no Change button
      : isRegistrationClosed()
        ? '<div class="deadline-warning">' +
          '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>' +
          '<span>Registration deadline has passed &mdash; session changes are no longer available.</span>' +
          '</div>' +
          '' +
          ''
        : '<button class="btn-secondary" onclick="goChangeSlot()" ' +
          (submitting ? "disabled" : "") +
          ">Change test time</button>") +
    "" +
    (isRegistrationClosed()
      ? ''
      : '<button class="btn-danger" onclick="cancelRegistration()" ' +
        (submitting ? "disabled" : "") +
        ">Cancel my seat</button>") +
    "</div></div>"
  );
}

var newSpeakChoice = null;
var moveTo = null; // the new session, while its speaking time is being chosen
var changeSpeakError = null;

function goChangeSpeakSlot() {
  newSpeakChoice = null;
  moveTo = null;
  changeSpeakError = null;
  step = 7;
  render();
}
function keepSeat() { moveTo = newSlotChoice = newSpeakChoice = null; step = 3; render(); }

function selectNewSpeak(label) {
  newSpeakChoice = label;
  changeSpeakError = null;
  render();
}

function renderChangeSpeak() {
  var reg = getRegistration();
  if (!reg) {
    step = 1;
    return renderStep1();
  }
  var si = SLOTS.find(function (s) {
    return moveTo ? s.id === moveTo : s.id === reg.slotId || s.label === reg.slotLabel;
  });
  if (!si) {
    step = 3;
    return renderManage();
  }

  var currentSpeak = String(reg.speakTime || "").replace(/ \(est\.\)$/, "").trim();

  var times = speakTimes(si, newSpeakChoice, currentSpeak, "selectNewSpeak", !!moveTo);
  var canConfirm = !!newSpeakChoice && (!!moveTo || newSpeakChoice !== currentSpeak);
  var errCard = changeSpeakError
    ? '<div class="err-banner" style="margin-bottom:14px"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg><span>' + esc(changeSpeakError) + '</span></div>'
    : "";

  return (
    errCard +
    '<div class="selected-slot-recap"><div class="recap-time">Test at ' + esc(moveTo ? si.label : plainTime(reg.slotLabel)) + (moveTo ? "" : currentSpeak ? ", speaking now at " + esc(currentSpeak) : "") + "</div></div>" +
    times.html +
    (times.open ? "" : '<div class="err-banner" role="status">No other speaking times are left for this session.</div>') +
    '<div class="actions"><button class="btn-primary" onclick="confirmChangeSpeakSlot()" ' + (canConfirm && !submitting ? "" : "disabled") + '>' +
    (submitting ? "Saving…" : newSpeakChoice ? "Speak at " + esc(newSpeakChoice) : "Choose a time") +
    '</button>' +
    '<button class="btn-secondary" onclick="keepSeat()">' + (moveTo ? "Keep my seat" : currentSpeak ? "Keep my time" : "Later") + '</button></div>'
  );
}

async function confirmChangeSpeakSlot() {
  if (!newSpeakChoice || submitting) return;
  var reg = getRegistration();
  if (!reg) return;
  if (moveTo) return saveMove(moveTo, newSpeakChoice);

  var currentSpeak = String(reg.speakTime || "").replace(/ \(est\.\)$/, "").trim();
  if (newSpeakChoice === currentSpeak) return;

  changeSpeakError = null;
  submitting = true;
  render();

  try {
    var payload = {
      CandidateNumber: reg.candidateNumber || reg.CandidateNumber || reg.candidatenumber,
      Phone: reg.phone,
      NewSpeakingTime: newSpeakChoice
    };

    var res = await fetch(API + "/change-speaking-slot", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    var data = await res.json();
    if (res.ok && data.ok) {
      reg.speakTime = data.speakingTime || newSpeakChoice;
      saveRegistration(reg);
      showToast("Speaking time updated to " + reg.speakTime, "success");
      await loadSessionConfig();
      step = 3;
    } else {
      changeSpeakError = data.error === "SPEAKING_SLOT_FULL"
        ? "Sorry! That speaking slot was just taken by another candidate. Please select another slot."
        : (data.message || data.error || "Failed to update speaking time.");
      showToast(changeSpeakError, "error");
      await loadSessionConfig();
    }
  } catch (err) {
    changeSpeakError = "Network error updating speaking time. Please check your connection.";
    showToast(changeSpeakError, "error");
  } finally {
    submitting = false;
    render();
  }
}

function renderChangeSlot() {
  var reg = getRegistration();
  // FIX: Guard against null reg (e.g. localStorage cleared mid-session)
  if (!reg) {
    step = 1;
    return renderStep1();
  }
  var errBanner = loadError
    ? '<div class="err-banner">Could not load live seat data — please refresh.</div>'
    : "";
  var cards = SLOTS.map(function (s) {
    return sessionCard(s, newSlotChoice === s.id, s.id === reg.slotId, "selectNewSlot");
  }).join("");
  var canConfirm =
    newSlotChoice && newSlotChoice !== reg.slotId &&
    (seats[newSlotChoice] === undefined || seats[newSlotChoice] > 0);
  return (
    errBanner +
    '<div class="time-grid">' +
    cards +
    "</div>" +
    '<div class="actions"><button class="btn-primary" onclick="confirmChangeSlot()" ' +
    (canConfirm && !submitting ? "" : "disabled") +
    ">" +
    (submitting ? "Saving\u2026" : newSlotChoice ? "Continue" : "Choose a time") +
    "</button>" +
    '<button class="btn-secondary" onclick="keepSeat()">Keep my seat</button></div>'
  );
}

function render() {
  if (step !== 3) stopTgStatusPolling();
  syncHistory(); // nav.js

  var appEl = document.getElementById("app");
  if (appEl) {
    if (step === 99) {
      appEl.classList.add("admin-mode");
    } else {
      appEl.classList.remove("admin-mode");
    }
  }

  document.body.classList.toggle("is-admin", step === 99);

  var el = document.getElementById("main");
  var html = "", gate = [1, 2, 5, 6].indexOf(step) !== -1 && needsTelegram();
  if (gate) {
    step = homeStep();
    html = renderTelegramFirst();
  } else if (step === 1) {
    html = renderStep1();
  }
  else if (step === 5) html = renderExamType();
  else if (step === 6) html = renderSpeakingGrid();
  else if (step === 2) {
    html = renderStep2();
  } else if (step === 3) html = renderManage();
  else if (step === 4) html = renderChangeSlot();
  else if (step === 7) html = renderChangeSpeak();
  else if (step === 10) html = renderCycleNotice();
  else if (step === HISTORY_STEP) html = renderHistory();
  else if (step === 99) {
    html = adminAuthenticated
      ? renderAdminChrome(renderAdminPanelHTML())
      : '<div class="admin-login-wrap">' + renderAdminLoginHTML() + "</div>";
  } else {
    step = 1;
    html = renderStep1();
  }

  prevStep = step;
  var fresh = showScreen(el, html, step === 99 ? "admin " + adminAuthenticated + " " + adminActiveTab + " " + adminBotSubtab : gate ? "telegram" : String(step));
  makeCardsAccessible();
  var here = fresh && document.querySelector(".admin-nav [aria-current]");
  if (here) here.closest(".admin-nav").scrollLeft = here.offsetLeft - 24; // on a phone the menu is a row
  updateSide();
  updateSteps();

  if (step === 2 && !gate) {
    attachNameHandler();
    attachPhoneHandler();
  } else if (step === 99 && !adminAuthenticated) {
    setTimeout(function () {
      var inp = document.getElementById("admin-pw-input");
      if (inp) {
        inp.focus();
        inp.onkeydown = function (e) {
          if (e.key === "Enter") adminLogin();
        };
      }
    }, 50);
  }

  updateCycleStatus();
  saveDraft();

  // Admin FAB: show on non-admin screens when authenticated
  updateAdminFab();
}

// Signature element: which test cycle am I part of, and until when.
function updateCycleStatus() {
  var el = document.getElementById("cycle-status");
  if (!el) return;
  if (step === 99 || step === 3 || step === 20) { // the ticket says it already
    el.innerHTML = "";
    return;
  }
  var reg = getRegistration();
  var cls = "cycle-status";
  var text = "";
  if (reg && isStaleRegistration(reg)) {
    cls += " cs-warn";
    text =
      "A new test cycle is open for <strong>" + esc(formatTestDate(testDate)) +
      "</strong>. Your saved details carry over — choose a seat for this test.";
  } else if (reg) {
    var regPending = reg.confirmed !== true && reg.expired !== true;
    if (regPending) {
      // The seat is not the student's yet, so the header must not claim it is.
      cls += " cs-warn";
      text =
        "Your seat is held, <strong>not confirmed yet</strong>" +
        ' · <a href="#step3" onclick="return goManage(event)">Open</a>';
    } else if (reg.expired !== true) {
      text =
        "Your seat is confirmed" + (testDate ? " for <strong>" + esc(formatTestDate(testDate)) + "</strong>" : "") +
        (reg.slotLabel ? " · " + esc(plainTime(reg.slotLabel)) : "") +
        ' · <a href="#step3" onclick="return goManage(event)">Manage booking</a>';
    }
  } else if (isRegistrationClosed()) {
    cls += " cs-off";
    text = "Registration is closed for the current test. Keep this page for the next cycle.";
  } else {
    var closeIn = deadline ? deadline.getTime() - Date.now() : null;
    text = deadline
      ? "Registration is open until <strong>" + esc(formatDeadline(deadline)) + "</strong>"
      : "Registration is open" + (testDate ? "" : ". The date will be announced");
    if (closeIn !== null && closeIn > 0 && closeIn < 48 * 60 * 60 * 1000) {
      cls += " cs-warn";
    }
  }
  el.className = cls;
  el.innerHTML =
    '<span class="cs-dot" aria-hidden="true"></span>' +
    '<span class="cs-text">' + text + "</span>";
}
function goManage(ev) {
  if (ev) ev.preventDefault();
  step = getRegistration() ? 3 : 1;
  render();
  return false;
}

// Clickable cards are plain divs/spans (session picker, speaking grid, school
// choice, "Change" links). Give them button/radio semantics and Enter/Space
// activation so the flow is usable without a mouse.
function makeCardsAccessible() {
  var nodes = document.querySelectorAll("#main [onclick]");
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i];
    if (["BUTTON", "A", "INPUT", "SELECT", "LABEL"].indexOf(n.tagName) !== -1) continue;

    var isRadio = n.classList.contains("radio-card");
    n.setAttribute("role", isRadio ? "radio" : "button");
    if (isRadio) n.setAttribute("aria-checked", n.classList.contains("selected") ? "true" : "false");
    else if (n.classList.contains("time-card") || n.classList.contains("speak-cell") || n.classList.contains("exam-card"))
      n.setAttribute("aria-pressed", n.classList.contains("selected") || n.classList.contains("ec-main") || n.classList.contains("ec-speaking") ? "true" : "false");

    var blocked = n.classList.contains("full") || n.classList.contains("disabled") || n.classList.contains("ec-full");
    n.setAttribute("tabindex", blocked ? "-1" : "0");
    if (blocked) n.setAttribute("aria-disabled", "true");

    if (!n.__kbdActivate) {
      n.__kbdActivate = true;
      n.addEventListener("keydown", function (e) {
        if (e.key !== "Enter" && e.key !== " " && e.key !== "Spacebar") return;
        e.preventDefault();
        this.click();
      });
    }
  }
}

function updateAdminFab() {
  var existing = document.getElementById("admin-fab");
  if (adminAuthenticated && step !== 99) {
    if (!existing) {
      var fab = document.createElement("button");
      fab.id = "admin-fab";
      fab.className = "admin-fab";
      fab.innerHTML = '&#9881; Admin';
      fab.onclick = enterAdmin;
      document.body.appendChild(fab);
    }
  } else if (existing) {
    existing.remove();
  }
}

// --- Toast Notification System ---
function showToast(message, type) {
  type = type || "info";
  var container = document.getElementById("toast-container");
  if (!container) {
    container = document.createElement("div");
    container.id = "toast-container";
    container.className = "toast-container";
    document.body.appendChild(container);
  }
  var toast = document.createElement("div");
  toast.className = "toast " + type;
  var icon = type === "success" ? "&#10003;" : type === "error" ? "&#10007;" : "&#8505;";
  toast.innerHTML = '<span>' + icon + '</span><span>' + message + '</span>';
  container.appendChild(toast);
  setTimeout(function () {
    toast.classList.add("toast-out");
    setTimeout(function () { toast.remove(); }, 300);
  }, type === "error" ? 7000 : 3000);
}

// --- Actions ---
function selectSlot(id) {
  if (VALID_SLOT_IDS.indexOf(id) === -1) return;
  form.slot = id; // pressing it again keeps it
  render();
}

function selectNewSlot(id) {
  if (VALID_SLOT_IDS.indexOf(id) === -1) return;
  newSlotChoice = id;
  render();
}

function goNext() {
  if (!form.slot) return;
  var slotAvail = seats[form.slot] === undefined ? true : seats[form.slot] > 0;
  if (!slotAvail) return;
  errors = {};
  if (isMSSession(form.slot)) {
    form.speak = null;
    step = 6;
  } else {
    examType = null;
    step = 2;
  }
  render();
}

function selectSpeak(label) {
  form.speak = label;
  render();
}

function goSpeakNext() {
  if (!form.speak || !form.slot) return;
  // Server is authoritative — but check the pool client-side for fast feedback.
  var pid = speakPoolId(form.speak);
  var rem = seats[pid] !== undefined ? Number(seats[pid]) : null;
  if (rem !== null && rem <= 0) {
    showToast("Sorry, that speaking slot just filled up. Please choose another.", "error");
    form.speak = null;
    render();
    return;
  }
  errors = {};
  step = 2;
  render();
}
async function goToDetails() {
  if (!examType) return;
  var reg = getRegistration();
  // Already registered for this exact slot with a DIFFERENT exam type → perform switch
  if (
    reg &&
    reg.slotId === form.slot &&
    reg.examType &&
    reg.examType !== examType
  ) {
    await doExamTypeSwitch(reg, examType);
    return;
  }
  // Same slot, same type (shouldn't normally happen) → just go to manage
  if (reg && reg.slotId === form.slot && reg.examType === examType) {
    step = 3;
    render();
    return;
  }
  var pid = poolId(form.slot, examType);
  if (!(seats[pid] > 0)) {
    showToast("Sorry, that pool just filled up. Please choose again.", "error");
    step = 5;
    render();
    return;
  }
  step = 2;
  errors = {};
  render();
}

// Navigate from manage screen back to the exam type picker for the registered session
function goChangeExamType() {
  var reg = getRegistration();
  if (!reg || !reg.examType) return;
  if (isRegistrationClosed()) {
    showToast("Registration is closed — you can no longer change your exam type.", "error");
    return;
  }
  form.slot = reg.slotId;
  examType = reg.examType; // pre-select current so it shows highlighted
  step = 5;
  render();
}

// Perform an exam-type switch for an already-registered student.
// Called from goToDetails when student picks a different type on step 5.
async function doExamTypeSwitch(reg, newET) {
  var slotInfo = SLOTS.find(function (s) {
    return s.id === reg.slotId;
  });
  if (!slotInfo || !isMSSession(reg.slotId)) {
    showToast("Exam type switching is not available for this session.", "error");
    step = 3;
    render();
    return;
  }
  var newPool = poolId(reg.slotId, newET);
  var oldPool = poolId(reg.slotId, reg.examType);
  if (!(seats[newPool] > 0)) {
    alert(
      "Sorry, the " +
        (newET === "speaking" ? "Speaking First" : "Main") +
        " pool is full for this session.",
    );
    step = 3;
    render();
    return;
  }
  submitting = true;
  step = 3;
  render();
  var cleanPhone = reg.phone.replace(/\D/g, "");
  var newSeatClaimed = false;
  // Calculate position BEFORE claiming seat so myPos is based on pre-claim state
  var sched = calcSchedule(reg.slotId, newET);
  try {
    await updateSeat(newPool, -1);
    newSeatClaimed = true;
    try {
      await restoreOldSeat(oldPool);
    } catch (e) {}
    reg.examType = newET;
    reg.speakTime = sched ? sched.speakTime : undefined;
    if (!reg.speakTime) delete reg.speakTime;
    if (newET === "speaking" && sched && sched.mainTime)
      reg.mainTime = sched.mainTime;
    else delete reg.mainTime;
    saveRegistration(reg);
    // Update sheet: ExamType + new times (sheetTime appends " (est.)" to prevent Sheets decimal conversion)
    var sheetFields = {
      ExamType: newET === "speaking" ? "Speaking" : "Main",
      SpeakingTime: sheetTime(sched ? sched.speakTime : reg.speakTime),
      MainTime: sheetTime(sched ? sched.mainTime : reg.mainTime),
    };
    try {
      await updateRegistrationRecord("998" + cleanPhone, sheetFields);
    } catch (e) {}
    // Recalculate all students' times in this session (positions shift after the switch)
    try {
      await recalculateSpeakingTimes(reg.slotId);
    } catch (e) {}
    submitting = false;
    step = 3;
    render();
  } catch (err) {
    submitting = false;
    if (newSeatClaimed) {
      try {
        await restoreOldSeat(oldPool);
      } catch (e) {}
      // sched was computed before the try block — reuse it
      reg.examType = newET;
      reg.speakTime = sched ? sched.speakTime : undefined;
      if (!reg.speakTime) delete reg.speakTime;
      if (newET === "speaking" && sched && sched.mainTime)
        reg.mainTime = sched.mainTime;
      else delete reg.mainTime;
      saveRegistration(reg);
      step = 3;
    }
    render();
    if (!newSeatClaimed)
      alert(
        "Could not switch exam type — please check your connection and try again.",
      );
  }
}

function backToExamType() {
  readFormFromDOM();
  step = 5;
  errors = {};
  render();
}
function selectET(et) {
  examType = et;
  render();
}
function goBackToStep1() {
  readFormFromDOM();
  examType = null;
  errors = {};
  // If already registered, go back to manage screen (student came via goChangeExamType)
  var existingReg = getRegistration();
  if (existingReg && !isStaleRegistration(existingReg)) {
    step = 3;
    render();
    return;
  }
  step = 1;
  render();
}
function goBack() {
  readFormFromDOM();
  var si = SLOTS.find(function (s) {
    return s.id === form.slot;
  });
  if (si && isMSSession(form.slot)) {
    step = 6;
  } else {
    examType = null;
    step = 1;
  }
  errors = {};
  render();
}
function goChangeSlot() {
  if (isRegistrationClosed()) {
    // Button is already disabled; this is a safety net
    return;
  }
  newSlotChoice = null;
  moveTo = null;
  step = 4;
  render();
}

function setSchool(val) {
  if (val !== "adam_johns" && val !== "other") return;
  readFormFromDOM();
  form.school = val;
  document.querySelectorAll(".radio-card").forEach(function (card) {
    var isSel = card.getAttribute("data-val") === val;
    card.classList.toggle("selected", isSel);
    card.querySelector(".radio-circle").classList.toggle("on", isSel);
  });
  var errEl = document.getElementById("err-school");
  if (errEl) errEl.remove();
  delete errors.school;
}

function validate() {
  readFormFromDOM();
  var e = {};
  var cleanName = form.name.replace(/[^a-zA-Z '\-]/g, "").trim();
  if (!cleanName) e.name = "Full name is required";
  else if (cleanName.length < 2) e.name = "Name must be at least 2 characters";
  form.name = cleanName;
  var digits = form.phone.replace(/\D/g, "");
  if (!form.phone.trim()) e.phone = "Phone number is required";
  else if (digits.length < 9) e.phone = "Enter 9 digits, e.g. 90-999-99-99";
  if (!form.school) e.school = "Please select where you study";
  // Slot is only required in CDI mode — Regular mode has no session picker.
  if (registrationMode !== "regular") {
    if (!form.slot || VALID_SLOT_IDS.indexOf(form.slot) === -1)
      e.slot = "Please select a valid session";
  }
  return e;
}

async function submitForm() {
  if (submitting) return;
  errors = validate();
  if (Object.keys(errors).length > 0) {
    render();
    var wrong = document.getElementById(errors.name ? "inp-name" : errors.phone ? "inp-phone" : "");
    if (wrong) wrong.focus();
    return;
  }
  if (isRegistrationClosed()) {
    showToast("Registration is now closed.", "error");
    render();
    return;
  }
  // A registration kept from an earlier test must not stand in for this one.
  var kept = getRegistration();
  if (kept && !isStaleRegistration(kept)) {
    step = 3;
    render();
    return;
  }

  // ── Regular mode submit: no slot, no seats, minimal payload ──────────
  if (registrationMode === "regular") {
    submitting = true;
    var rBtn = document.querySelector(".btn-primary");
    if (rBtn) { rBtn.disabled = true; rBtn.innerHTML = '<svg class="btn-spinner" viewBox="0 0 50 50"><circle cx="25" cy="25" r="20" fill="none" stroke-width="5"></circle></svg> Registering…'; }
    try {
      var rSchool = form.school === "adam_johns" ? "Adam & John's" : "Other";
      var rClean = form.phone.replace(/\D/g, "");
      var arrivalHHMM = regularArrivalHHMM();
      var rPayload = {
        Timestamp: new Date().toISOString(),
        Name: form.name.trim(),
        Phone: "998" + rClean,
        Session: arrivalHHMM ? "Regular @ " + arrivalHHMM : "Regular",
        School: rSchool,
      };
      var rResp = await addRegistration(rPayload);
      var rReg = {
        name: form.name.trim(),
        phone: form.phone,
        slotId: "regular",
        slotLabel: arrivalHHMM ? "Regular @ " + arrivalHHMM : "Regular",
        school: rSchool,
        regular: true,
        arrivalAt: regularConfig.arrivalAt,
        instructions: regularConfig.instructions,
        candidateNumber: (rResp && rResp.candidateNumber) || rPayload.CandidateNumber,
        linkToken: (rResp && rResp.linkToken) || "",
        heldUntil: Date.now() + (Number(rResp && rResp.holdMinutes) || 45) * MS_PER_MINUTE,
      };
      if (rResp && rResp.confirmed) rReg.confirmed = true;
      saveRegistration(rReg);
      await confirmSignedIn(rReg);
      renewalAttempted = false;
      submitting = false;
      step = 3;
      render();
    } catch (err) {
      submitting = false;
      var rb = document.querySelector(".btn-primary");
      if (rb) { rb.disabled = false; rb.innerHTML = "Reserve my seat"; }
      if (err.message === "SIGN_IN") askSignIn();
      else if (err.message === "DUPLICATE_PHONE") {
        if (await tryAutoRenewal()) return;
        errors.phone = "";
        render();
        offerRenewal();
      } else {
        showToast("Your seat is not reserved yet: " + err.message, "error");
      }
    }
    return;
  }

  var slotInfo = SLOTS.find(function (s) {
    return s.id === form.slot;
  });
  if (!slotInfo) {
    render();
    return;
  }
  var isMS = isMSSession(form.slot);
  if (isMS && !form.speak) {
    step = 6;
    render();
    return;
  }
  var mainPool = form.slot;
  var spkPool = isMS ? speakPoolId(form.speak) : null;
  if (seats[mainPool] !== undefined && seats[mainPool] <= 0) {
    showToast("Sorry, this session just filled up. Please choose another time.", "error");
    step = 1;
    render();
    return;
  }
  if (spkPool && seats[spkPool] !== undefined && seats[spkPool] <= 0) {
    showToast("Sorry, that speaking slot just filled up. Please choose another.", "error");
    form.speak = null;
    step = 6;
    render();
    return;
  }
  submitting = true;
  var btn = document.querySelector(".btn-primary");
  if (btn) {
    btn.disabled = true;
    btn.innerHTML =
      '<svg class="btn-spinner" viewBox="0 0 50 50"><circle cx="25" cy="25" r="20" fill="none" stroke-width="5"></circle></svg> Registering&hellip;';
  }
  try {
    var schoolLabel = form.school === "adam_johns" ? "Adam & John's" : "Other";
    var cleanPhone = form.phone.replace(/\D/g, "");
    var mainStart = toMin(slotInfo.label);
    var spkStart = isMS ? toMin(form.speak) : null;
    var examTypeStr = null;
    if (isMS) examTypeStr = spkStart < mainStart ? "Speaking" : "Main";
    var payload = {
      Timestamp: new Date().toISOString(),
      Name: form.name.trim(),
      Phone: "998" + cleanPhone,
      Session: sheetTime(slotInfo.label),
      School: schoolLabel,
    };
    if (examTypeStr) payload.ExamType = examTypeStr;
    if (isMS) {
      payload.SpeakingTime = sheetTime(form.speak);
      payload.MainTime = sheetTime(slotInfo.label);
    }
    var respData = await addRegistration(payload);
    var regData = {
      name: form.name.trim(),
      phone: form.phone,
      slotId: form.slot,
      slotLabel: slotInfo.label,
      school: schoolLabel,
      candidateNumber: (respData && respData.candidateNumber) || payload.CandidateNumber,
      linkToken: (respData && respData.linkToken) || "",
        heldUntil: Date.now() + (Number(respData && respData.holdMinutes) || 45) * MS_PER_MINUTE,
    };
    if (respData && respData.confirmed) regData.confirmed = true;
    if (examTypeStr) regData.examType = examTypeStr.toLowerCase();
    if (isMS) {
      regData.speakTime = form.speak;
      regData.mainTime = slotInfo.label;
    }
    saveRegistration(regData);
    await confirmSignedIn(regData);
    renewalAttempted = false;
    clearDraft();
    await loadSessionConfig(); // Refresh authoritative seats map
    submitting = false;
    step = 3;
    render();
  } catch (err) {
    submitting = false;
    var freshBtn = document.querySelector(".btn-primary");
    if (freshBtn) {
      freshBtn.disabled = false;
      freshBtn.innerHTML = "Reserve my seat";
    }

    if (err.message === "SIGN_IN") askSignIn();
    else if (err.message === "DUPLICATE_PHONE") {
      if (await tryAutoRenewal()) return;
      errors.phone = "";
      render();
      offerRenewal();
    } else if (err.message === "SESSION_FULL") {
      showToast("Sorry, this main session just filled up. Please choose another session.", "error");
      await loadSessionConfig();
      step = 1;
      render();
    } else if (err.message === "SPEAKING_SLOT_FULL") {
      showToast("Sorry, that speaking slot just filled up. Please choose another speaking slot.", "error");
      await loadSessionConfig();
      form.speak = null;
      step = 6;
      render();
    } else {
      var banner = document.createElement("div");
      banner.className = "err-banner";
      banner.style.marginTop = "1rem";
      banner.textContent = "Your seat is not reserved yet: " + err.message;
      var existing = document.querySelector(".err-banner");
      if (existing) existing.remove();
      var pb = document.querySelector(".btn-primary");
      var before = pb && (pb.closest(".actions") || pb);
      if (before) before.parentNode.insertBefore(banner, before);
    }
  }
}

// True only when the server itself says that this seat does not exist: it was cancelled
// in the bot, by staff, or by an earlier press whose answer got lost.
async function seatGone(reg) {
  var cn = String(reg.candidateNumber || "").trim(), phone = String(reg.phone || "").replace(/\D/g, "").slice(-9);
  if (!cn || !phone) return false;
  try {
    var res = await fetch(API + "/telegram-status?Phone=" + phone + "&cn=" + encodeURIComponent(cn));
    var d = res.ok ? await res.json() : null;
    return !!d && d.ok === true && !String(d.candidateNumber || "").trim();
  } catch (e) { return false; }
}

async function performCancellationLogic(reg) {
  if (!reg) return;
  // The server counts the free seats from the registrations: removing the row frees them.
  var cancelledSlotId = reg.slotId;

  var cleanPhone = (reg.phone || "").replace(/\D/g, "");
  if (cleanPhone.startsWith("998")) {
    cleanPhone = cleanPhone.substring(3);
  }
  var cancelPhone = "998" + cleanPhone;

  if (cleanPhone.length > 3) {
    // The server wants the name or the candidate number with the phone.
    var headers = registrationAuthHeaders(), delRes = null, why = null;
    try {
      delRes = await fetch(API + "/Phone/" + phonePathSeg(cancelPhone) + "?sheet=Registrations", { method: "DELETE", headers: headers });
    } catch (e) { why = e; }
    if (!delRes || !delRes.ok) {
      if (!(await seatGone(reg))) throw why || Object.assign(new Error("Cancel error " + delRes.status), { refused: true });
      return "gone";
    }
  }

  if (VALID_SLOT_IDS.indexOf(cancelledSlotId) !== -1) {
    recalculateSpeakingTimes(cancelledSlotId).catch(function () {});
  }
}

async function cancelRegistration() {
  if (
    !confirm(
      "Are you sure you want to cancel your registration? Your seat will be released.",
    )
  )
    return;
  var reg = getRegistration();
  if (!reg) return;

  var cancelBtn = document.querySelector(".btn-danger");
  if (cancelBtn) {
    cancelBtn.disabled = true;
    cancelBtn.innerHTML =
      '<svg class="btn-spinner" viewBox="0 0 50 50"><circle cx="25" cy="25" r="20" fill="none" stroke-width="5"></circle></svg> Cancelling&hellip;';
  }

  try {
    var how = await performCancellationLogic(reg);
    showToast(how === "gone" ? "This seat was already released. Nothing is booked in this name." : "Your seat is cancelled.", "success");
    clearRegistration();
    clearDraft();
    form = { slot: null, speak: null, name: "", phone: "", school: "" };
    examType = null;
    if (person) { person.seats = person.seats.filter(function (s) { return s.cn !== String(reg.candidateNumber); }); adoptSeat(); fillFromAccount(); }
    // Regular mode has no step 1 — bounce to the details form so the student
    // can register again immediately if they want.
    step = homeStep();
    render();
  } catch (err) {
    if (cancelBtn) {
      cancelBtn.disabled = false;
      cancelBtn.textContent = "Cancel my seat";
    }
    alert(err && err.refused
      ? "The seat could not be released. Please tell the staff your candidate number: " + (reg.candidateNumber || "") + "."
      : "No answer from the server. Please check your connection and try again.");
  }
}

// Nothing is saved until the new speaking time is chosen too: leaving halfway keeps the seat as it was.
function confirmChangeSlot() {
  var reg = getRegistration();
  if (!reg || submitting || !newSlotChoice || newSlotChoice === reg.slotId || VALID_SLOT_IDS.indexOf(newSlotChoice) === -1) return;
  if (!isMSSession(newSlotChoice)) return saveMove(newSlotChoice, "");
  moveTo = newSlotChoice;
  newSpeakChoice = null;
  changeSpeakError = null;
  step = 7;
  render();
}

var MOVE_ERRORS = {
  SESSION_FULL: "That test time has just filled up. Your seat is unchanged.",
  SPEAKING_SLOT_FULL: "That speaking time was just taken. Your seat is unchanged. Please choose another.",
  SPEAKING_OVERLAPS_MAIN: "That speaking time is during your test. Please choose another.",
  REGISTRATION_CLOSED: "Registration is closed, so the time can't be changed any more. Your seat is unchanged.",
};
async function saveMove(slotId, speak) {
  var reg = getRegistration(), slot = SLOTS.find(function (s) { return s.id === slotId; });
  if (!reg || !slot || submitting) return;
  submitting = true;
  render();
  var problem = "", code = "";
  try {
    var res = await fetch(API + "/Phone/998" + String(reg.phone || "").replace(/\D/g, "").slice(-9) + "?sheet=Registrations", {
      method: "PATCH",
      headers: registrationAuthHeaders(),
      body: JSON.stringify({ data: {
        Session: sheetTime(slot.label), SpeakingTime: speak ? sheetTime(speak) : "", MainTime: speak ? sheetTime(slot.label) : "",
        ExamType: !speak ? "" : toMin(speak) < toMin(slot.label) ? "Speaking" : "Main",
      } }),
    });
    var d = await res.json().catch(function () { return {}; });
    if (!res.ok || !d.updated) { code = d.error || ""; problem = MOVE_ERRORS[code] || "The new time was not saved. Your seat is unchanged. Please tell the staff if this repeats."; }
  } catch (e) { problem = "No answer from the server. Please check your connection and try again."; }
  if (!problem) {
    reg.slotId = slot.id;
    reg.slotLabel = slot.label;
    delete reg.speakTime; delete reg.mainTime; delete reg.examType;
    if (speak) { reg.speakTime = speak; reg.mainTime = slot.label; reg.examType = toMin(speak) < toMin(slot.label) ? "speaking" : "main"; }
    saveRegistration(reg);
    moveTo = newSlotChoice = newSpeakChoice = null;
    step = 3;
    showToast("Your new time is saved.", "success");
  }
  try { await loadSessionConfig(); await followSeats(true); } catch (e) {}
  submitting = false;
  if (problem) {
    if (code === "SESSION_FULL") { moveTo = newSlotChoice = null; step = 4; }
    if (code === "SPEAKING_SLOT_FULL") newSpeakChoice = null;
    changeSpeakError = step === 7 ? problem : null;
    showToast(problem, "error");
  }
  render();
}

// --- Deadline helpers ---
var deadlineLoadError = null;
var sessionConfigError = null;
// loadDeadline() is defined once, further down (an older duplicate was removed).


// --- Session config helpers ---
// Migrate a legacy session entry to the new schema (mainSeats/mainDuration/etc).
function migrateLegacySession(s) {
  var legacyId = String(s.id || "");
  var newId = normalizeSlotId(legacyId);
  // speakingEnabled rules:
  //   - present on incoming row → honor it
  //   - legacy row with teachers > 0 → treat as enabled
  //   - else → disabled
  var teachers =
    s.teachers !== undefined
      ? Number(s.teachers)
      : s.speakingEnabled
        ? 1
        : 0;
  var speakingEnabled;
  if (s.speakingEnabled !== undefined) speakingEnabled = !!s.speakingEnabled;
  else speakingEnabled = teachers > 0;
  return {
    id: newId,
    label: s.label,
    period: s.period || "",
    mainSeats: Number(s.mainSeats) || Number(s.maxSeats) || MAX,
    mainDuration: Number(s.mainDuration) || MAIN_DURATION_DEFAULT,
    bufferMinutes:
      s.bufferMinutes !== undefined
        ? Number(s.bufferMinutes)
        : SPEAKING_GAP_DEFAULT,
    speakingDuration: Number(s.speakingDuration) || SPEAK_DURATION_DEFAULT,
    teachers: teachers,
    speakingEnabled: speakingEnabled,
  };
}

async function loadSessionConfig() {
  sessionConfigError = null;
  try {
    var res = await fetch(API + "?sheet=Settings");
    if (!res.ok) return;
    var rows = await res.json();
    if (!Array.isArray(rows)) return;

    var sMap = {};
    rows.forEach(function (r) {
      var k = r["Key"] || r["key"];
      var v = r["Value"] !== undefined ? r["Value"] : r["value"];
      if (k) sMap[k] = v;
    });

    // 1. Parse session_config
    if (sMap["session_config"]) {
      try {
        var parsed = JSON.parse(sMap["session_config"]);
        if (Array.isArray(parsed) && parsed.length) {
          SLOTS = parsed.map(migrateLegacySession);
          VALID_SLOT_IDS = SLOTS.map(function (s) { return s.id; });
          var newSeats = {};
          SLOTS.forEach(function (s) {
            newSeats[s.id] = seats[s.id] !== undefined ? seats[s.id] : s.mainSeats;
            newSeats["__max__" + s.id] = s.mainSeats;
          });
          Object.keys(seats).forEach(function (k) {
            if (k.indexOf("speak_") === 0 || k.indexOf("__max__speak_") === 0) {
              newSeats[k] = seats[k];
            }
          });
          seats = newSeats;
        }
      } catch (e) {
        sessionConfigError = "Session config error: " + e.message;
      }
    }

    // 2. Parse session_day_config
    if (sMap["session_day_config"]) {
      try {
        var d = JSON.parse(sMap["session_day_config"]);
        if (d && typeof d === "object") {
          if (d.dayStart) dayConfig.dayStart = d.dayStart;
          if (d.dayClose) dayConfig.dayClose = d.dayClose;
          dayConfig.dayCloseOverride = !!d.dayCloseOverride;
          dayConfig.keep = d.keep || "";
        }
      } catch (e) {}
    }
    normalizeDayConfig();

    // 3. Parse registration_mode
    if (sMap["registration_mode"]) {
      var mv = String(sMap["registration_mode"]).trim();
      if (mv === "regular") registrationMode = "regular";
      else if (mv === "cdi" || mv === "lr_only" || mv === "main_speaking") registrationMode = "cdi";
    }

    // 4. Parse regularConfig
    if (sMap["regular_arrival_at"] !== undefined) regularConfig.arrivalAt = String(sMap["regular_arrival_at"]);
    if (sMap["regular_instructions"] !== undefined) regularConfig.instructions = String(sMap["regular_instructions"]);

    // 5. Parse deadline & test_date
    if (sMap["deadline"]) deadline = new Date(sMap["deadline"]);
    if (sMap["test_date"]) testDate = new Date(sMap["test_date"]);

  } catch (err) {
    console.warn("Settings batch load error:", err);
  }
}

async function saveRegularConfig(cfg) {
  var res = await fetch(API + "?sheet=Settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      data: {
        Settings: {
          regular_arrival_at: cfg.arrivalAt || "",
          regular_instructions: cfg.instructions || ""
        }
      }
    }),
  });
  if (!res.ok) throw new Error("saveRegularConfig: HTTP " + res.status);
}

function getMaxSeats(slotId) {
  if (seats["__max__" + slotId] !== undefined) return seats["__max__" + slotId];
  // Speaking pool defaults to teachers count of the first session (assumed consistent).
  if (typeof slotId === "string" && slotId.indexOf("speak_") === 0) {
    return SLOTS.length ? Math.max(0, Number(SLOTS[0].teachers) || 0) : 0;
  }
  // Main pool defaults to that session's mainSeats.
  var s = SLOTS.find(function (sl) {
    return sl.id === slotId;
  });
  if (s) return Number(s.mainSeats) || Number(s.maxSeats) || MAX;
  return MAX;
}

async function saveTimetable(Settings) {
  var res = await fetch(API + "?sheet=Settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ data: { Settings: Settings } }) });
  if (!res.ok) throw new Error(res.status === 403 ? "please log in again" : "HTTP " + res.status);
  return res.json();
}

async function saveModeConfig(mode) {
  var res = await fetch(API + "/Key/registration_mode?sheet=Settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data: { Value: mode } }),
  });
  if (!res.ok) {
    var b = "";
    try {
      b = await res.text();
    } catch (e2) {}
    throw new Error("HTTP " + res.status + (b ? ": " + b.slice(0, 120) : ""));
  }
}

async function syncSeatsSheet(sessions) {
  // ── Step 1: Fetch live rows from the Seats sheet ──────────────────────
  var liveRows = [];
  try {
    var liveRes = await fetch(API + "?sheet=Seats");
    if (liveRes.ok) {
      var parsed = await liveRes.json();
      if (Array.isArray(parsed)) liveRows = parsed;
    }
  } catch (e) {
    /* network error — treat as empty sheet */
  }

  // Build a set of IDs that physically exist in the sheet right now
  var liveIds = liveRows
    .map(function (r) {
      return r["Slot"] || r["slot"] || "";
    })
    .filter(Boolean);

  // ── Step 1b: Pull the current Registrations roster ──────────────────
  // We reconcile every pool against actual registrations rather than relying
  // on delta math against the previous max. This is self-healing: any prior
  // drift (e.g. seat decrements that never got restored on cancellation) is
  // corrected on the next admin save.
  var regs = [];
  try {
    var rRes = await fetch(API + "?sheet=Registrations", {
      headers: { },
    });
    if (rRes.ok) {
      var rParsed = await rRes.json();
      if (Array.isArray(rParsed)) regs = rParsed;
    }
  } catch (e) {
    /* network error — treat as no registrations */
  }
  function stripEst(v) {
    return String(v || "").replace(/ \(est\.\)$/, "").trim();
  }
  function countMainFor(sessionLabel) {
    return regs.reduce(function (n, r) {
      return stripEst(r.Session || r.session) === sessionLabel ? n + 1 : n;
    }, 0);
  }
  function countSpeakFor(label) {
    return regs.reduce(function (n, r) {
      return stripEst(r.SpeakingTime || r.speakingtime) === label ? n + 1 : n;
    }, 0);
  }

  // ── Step 2: Build the updates list ────────────────────────────────────
  var updates = [];

  // Build complete desired set: a row per main session + one row per 15-min
  // speaking slot in the day grid (capacity = teachers).
  var desired = [];
  sessions.forEach(function (s) {
    var max = Number(s.mainSeats) || Number(s.maxSeats) || 1;
    var taken = countMainFor(s.label);
    desired.push({
      id: s.id,
      maxSeats: max,
      remaining: Math.max(0, max - taken),
      isSpeaking: false,
    });
  });
  var grid = buildSpeakingGrid(sessions, dayConfig);
  grid.forEach(function (g) {
    if (g.capacity <= 0) return; // teachers=0 → no speaking pools at all
    var taken = countSpeakFor(g.label);
    desired.push({
      id: g.poolId,
      maxSeats: g.capacity,
      remaining: Math.max(0, g.capacity - taken),
      isSpeaking: true,
    });
  });

  desired.forEach(function (d) {
    var existsInSheet = liveIds.indexOf(d.id) !== -1;
    updates.push({
      id: d.id,
      remaining: d.remaining,
      op: existsInSheet ? "patch" : "post",
    });
  });

  // Any live row NOT in the desired set should be deleted
  var desiredIds = desired.map(function (d) {
    return d.id;
  });
  liveIds.forEach(function (liveId) {
    if (desiredIds.indexOf(liveId) === -1) {
      updates.push({ id: liveId, op: "delete" });
    }
  });

  // ── Step 3: Fire single atomic batch update call for all seats ──
  var fullSeatsMap = {};
  desired.forEach(function (d) {
    fullSeatsMap[d.id] = d.remaining;
  });

  var postRes = await fetch(API + "?sheet=Seats", {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ data: { Seats: fullSeatsMap } }),
  });
  if (!postRes.ok) {
    throw new Error("Seat batch save failed (HTTP " + postRes.status + ")");
  }

  // ── Step 4: All calls succeeded — update memory ───────────────────────
  // Map desired entries by id so we can copy their max into the in-memory
  // cache alongside the new Remaining value.
  var maxById = {};
  desired.forEach(function (d) { maxById[d.id] = d.maxSeats; });
  updates.forEach(function (u) {
    if (u.op === "delete") {
      delete seats[u.id];
      delete seats["__max__" + u.id];
    } else {
      seats[u.id] = u.remaining;
      if (maxById[u.id] !== undefined) seats["__max__" + u.id] = maxById[u.id];
    }
  });
}

async function saveDeadline(isoString) {
  var res = await fetch(API + "/Key/deadline?sheet=Settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data: { Value: isoString } }),
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
}

async function saveTestDate(isoString) {
  var res = await fetch(API + "/Key/test_date?sheet=Settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data: { Value: isoString } }),
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
}

async function saveCleanupDelayDays(val) {
  var res = await fetch(API + "/Key/cleanup_delay_days?sheet=Settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data: { Value: String(val) } }),
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
}

async function clearDeadline() {
  var res = await fetch(API + "/Key/deadline?sheet=Settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data: { Value: "" } }),
  });
  if (!res.ok) {
    var body = "";
    try {
      body = await res.text();
    } catch (e2) {}
    throw new Error(
      "HTTP " + res.status + (body ? ": " + body.slice(0, 120) : ""),
    );
  }
}

async function loadDeadline() {
  deadlineLoadError = null;
  try {
    // 1. Load Registration Deadline
    var res1 = await fetch(API + "/search?sheet=Settings&Key=deadline");
    if (res1.ok) {
      var rows1 = await res1.json();
      if (rows1 && rows1.length) {
        var val1 = rows1[0]["Value"] !== undefined ? rows1[0]["Value"] : rows1[0]["value"];
        if (val1) deadline = new Date(val1);
      }
    }
    
    // 2. Load Actual Test Date
    var res2 = await fetch(API + "/search?sheet=Settings&Key=test_date");
    if (res2.ok) {
      var rows2 = await res2.json();
      if (rows2 && rows2.length) {
        var val2 = rows2[0]["Value"] !== undefined ? rows2[0]["Value"] : rows2[0]["value"];
        if (val2) testDate = new Date(val2);
      }
    }

    // 3. Load Auto-Cleanup Delay (Days)
    cleanupDelayDays = 2; // default
    var res3 = await fetch(API + "/search?sheet=Settings&Key=cleanup_delay_days");
    if (res3.ok) {
      var rows3 = await res3.json();
      if (rows3 && rows3.length) {
        var val3 = rows3[0]["Value"] !== undefined ? rows3[0]["Value"] : rows3[0]["value"];
        if (val3 !== undefined && val3 !== "") {
          var num = parseInt(val3, 10);
          if (!isNaN(num) && num >= 0) cleanupDelayDays = num;
        }
      }
    }
  } catch (e) {
    deadlineLoadError = "Could not reach Settings sheet: " + e.message;
  }
}

function formatTestDate(d) {
  if (!d) return "Not set";
  return d.toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
}

function toLocalDateString(d) {
  if (!d) return "";
  var pad = function (n) { return String(n).padStart(2, "0"); };
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}

function isRegistrationClosed() {
  if (!deadline) return false;
  return new Date() > deadline;
}

function formatDeadline(d) {
  if (!d) return "Not set";
  return d.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// Returns a datetime-local-compatible string in LOCAL time (not UTC)
function toLocalDatetimeString(d) {
  if (!d) return "";
  var pad = function (n) {
    return String(n).padStart(2, "0");
  };
  return (
    d.getFullYear() +
    "-" +
    pad(d.getMonth() + 1) +
    "-" +
    pad(d.getDate()) +
    "T" +
    pad(d.getHours()) +
    ":" +
    pad(d.getMinutes())
  );
}

function enterAdmin() {
  adminStatus = "";
  step = 99;
  render();
  adminStart();
}
function adminStart() {
  if (step !== 99 || !adminAuthenticated) return;
  adminSwitchTab(adminActiveTab);
  if (!botHealth) adminLoadBotHealth();
}
// --- Admin panel ---
function onHeaderClick() {
  headerClickCount++;
  if (headerClickTimer) clearTimeout(headerClickTimer);
  if (headerClickCount >= 5) {
    headerClickCount = 0;
    enterAdmin();
    return;
  }
  headerClickTimer = setTimeout(function () {
    headerClickCount = 0;
  }, HEADER_CLICK_RESET_MS);
}

async function adminLogin() {
  var input = document.getElementById("admin-pw-input");
  if (!input) return;
  var val = input.value;
  if (!val) return;
  var say = function (text) {
    var el = document.getElementById("admin-status");
    if (el) { el.textContent = text; el.className = "admin-status err"; }
  };
  var res;
  try {
    res = await fetch(API + "/admin/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: val }) });
  } catch (e) {
    return say("Could not reach the server. Check the connection and try again.");
  }
  if (res.ok) {
    adminAuthenticated = true;
    adminStatus = "";
    try { sessionStorage.setItem("adminIn", "1"); } catch (e) {}
    render();
    adminStart();
  } else {
    say(res.status === 429 ? "Too many wrong passwords. Wait 15 minutes and try again." : res.status === 401 ? "This password is not right." : "The server answered " + res.status + ". Try again.");
    input.value = "";
  }
}

// The public "home" screen depends on mode + registration state, mirroring the
// page-load/popstate bootstrap: an existing registration → manage (3); Regular
// mode → details form (2, there is no session-picker step 1); CDI → picker (1).
// Used by the admin-exit paths so switching mode then leaving lands correctly
// instead of stranding the user on the step-1 session list (the "CDI" view).
function homeStep() {
  if (getRegistration()) return 3;
  return registrationMode === "regular" ? 2 : 1;
}

function closeAdmin() {
  if (adminSaveTimer) {
    clearTimeout(adminSaveTimer);
    adminSaveTimer = null;
  }
  adminSessionDraft = null;
  // Keep adminAuthenticated = true so user can re-enter via FAB
  adminStatus = "";
  step = homeStep();
  render();
}

// The sign-in lasts 8 hours. When it is over, the next request says so and the password is asked again.
function adminForget() {
  adminAuthenticated = false;
  try { sessionStorage.removeItem("adminIn"); } catch (e) {}
}
(function () {
  var plain = window.fetch;
  window.fetch = function () {
    return plain.apply(this, arguments).then(function (r) {
      if (r.status === 403 && adminAuthenticated && r.headers.get("X-Sign-In") === "admin") {
        adminForget();
        if (step === 99) render();
        showToast("Your sign-in is over. Enter the password again", "info");
      }
      return r;
    });
  };
})();

function adminLogout() {
  fetch(API + "/admin/logout", { method: "POST" }).catch(function () {});
  adminForget();
  adminStatus = "";
  adminSessionDraft = null;
  step = homeStep();
  render();
  showToast("Logged out of admin", "info");
}

function renderAdminLoginHTML() {
  return (
    '<div class="admin-panel">' +
    '<h1 class="admin-title">Admin</h1>' +
    '<p class="admin-sub">Dates, sessions, candidates, results and the bot.</p>' +
    '<input id="admin-pw-input" class="admin-input" type="password" placeholder="Password" aria-label="Admin password" autocomplete="current-password" />' +
    '<button class="btn-primary" onclick="adminLogin()">Sign in</button>' +
    '<div id="admin-status" class="admin-status err" role="alert">' +
    (adminStatus || "") +
    "</div>" +
    '<button class="btn-secondary" onclick="closeAdmin()">Back</button>' +
    "</div>"
  );
}

function renderAdminPanelHTML() {
  var tabs = "";
  if (adminActiveTab === "home") return renderHomeHTML();
  if (adminActiveTab === "deadline") return renderDatesHTML();
  if (adminActiveTab === "bot") {
    return renderBotTabHTML(tabs);
  }

  if (adminActiveTab === "results") {
    return renderResultsTabHTML(tabs);
  }

  if (adminActiveTab === "backups") return renderBackupsHTML();
  if (adminActiveTab === "accounts") return renderAccountsHTML();
  if (adminActiveTab === "candidates") {
    return renderCandidatesTabHTML(tabs);
  }

  if (adminActiveTab === "students") {
    return renderRosterTabHTML(tabs);
  }

  // Mode tab — Regular vs CDI.
  if (adminActiveTab === "mode") {
    var isRegular = registrationMode === "regular";
    return (
      '<div class="admin-panel"><div class="admin-title">Registration type</div>' +
      '<p class="ro-note">Choose how candidates register.</p>' +
      '<div class="mode-card' +
      (!isRegular ? " mode-on" : "") +
      '" onclick="adminSetMode(\'cdi\')">' +
      '<div class="mode-card-title">CDI (sessions)' +
      (!isRegular ? ' <span class="mode-badge">ACTIVE</span>' : "") +
      "</div>" +
      '<div class="mode-card-desc">Candidates choose a session and, if it has speaking, a speaking time. You set both under Sessions.</div>' +
      "</div>" +
      '<div class="mode-card' +
      (isRegular ? " mode-on" : "") +
      '" onclick="adminSetMode(\'regular\')">' +
      '<div class="mode-card-title">Regular' +
      (isRegular ? ' <span class="mode-badge">ACTIVE</span>' : "") +
      "</div>" +
      '<div class="mode-card-desc">Everybody comes at one time, so candidates only fill in their details. There is no limit on seats; registration ends on its closing date.</div>' +
      "</div>" +
      '<div id="admin-mode-status" class="admin-status"></div>' +
      '</div>'
    );
  }

  // Sessions tab — branches by mode. In Regular mode it becomes an "Event
  // details" editor (single arrival time + instructions). In CDI mode it
  // shows the full session-list editor + capacity preview.
  if (registrationMode === "regular") {
    var rcfg = adminRegularDraft || {
      arrivalAt: regularConfig.arrivalAt || "",
      instructions: regularConfig.instructions || "",
    };
    adminRegularDraft = rcfg;
    var arrivalStr = "";
    if (rcfg.arrivalAt) {
      var d = new Date(rcfg.arrivalAt);
      if (!isNaN(d.getTime())) arrivalStr = toLocalDatetimeString(d);
    }
    return (
      '<div class="admin-panel"><div class="admin-title">Event details</div>' +
      tabs +
      '<div style="font-size:12px;color:var(--muted);margin-bottom:12px">Regular mode is active. Set one universal arrival time and any extra instructions students should see. The date registration closes is under Dates.</div>' +
      '<div style="margin-top:12px"><label style="font-size:13px;font-weight:500;color:var(--text);display:block;margin-bottom:6px">Arrival datetime</label>' +
      '<input id="admin-regular-arrival" class="admin-input" type="datetime-local" value="' + esc(arrivalStr) + '" oninput="adminRegularDraft.arrivalAt = (function(v){ if(!v) return ""; var p = v.split(/[\\-T:]/); var d = new Date(+p[0], +p[1]-1, +p[2], +p[3], +p[4]); return isNaN(d.getTime()) ? "" : d.toISOString(); })(this.value)" />' +
      '</div>' +
      '<div style="margin-top:12px"><label style="font-size:13px;font-weight:500;color:var(--text);display:block;margin-bottom:6px">Extra instructions <span style="color:var(--muted);font-weight:400">(shown in confirmation + bot DMs)</span></label>' +
      '<textarea id="admin-regular-instructions" class="admin-input" rows="4" style="width:100%;resize:vertical" oninput="adminRegularDraft.instructions = this.value" placeholder="e.g. Bring two photos and your passport. Doors open 10 min before arrival.">' + esc(rcfg.instructions) + '</textarea>' +
      '</div>' +
      '<div id="admin-sessions-status" class="admin-status"></div>' +
      '<button class="btn-primary" style="margin-top:12px" onclick="adminSaveRegular()">Save event details</button>' +
      '<button class="btn-secondary" onclick="adminRegularDraft=null;render()">Discard changes</button>' +
      '</div>'
    );
  }

  // CDI mode — full session list editor below.
  var draft =
    adminSessionDraft ||
    SLOTS.map(function (s) {
      return {
        id: s.id,
        label: s.label,
        mainSeats: s.mainSeats || getMaxSeats(s.id),
        period: s.period || "",
        mainDuration: Number(s.mainDuration) || MAIN_DURATION_DEFAULT,
        bufferMinutes:
          s.bufferMinutes !== undefined
            ? Number(s.bufferMinutes)
            : SPEAKING_GAP_DEFAULT,
        speakingDuration: Number(s.speakingDuration) || SPEAK_DURATION_DEFAULT,
        teachers: s.teachers !== undefined ? Number(s.teachers) : 0,
        speakingEnabled: s.speakingEnabled !== undefined
          ? !!s.speakingEnabled
          : (Number(s.teachers) || 0) > 0,
      };
    });
  adminSessionDraft = draft;
  if (!adminDayDraft) {
    adminDayDraft = {
      dayStart: dayConfig.dayStart || "",
      dayClose: dayConfig.dayClose || "",
      dayCloseOverride: !!dayConfig.dayCloseOverride,
    };
  }

  // Capacity preview — uses the live draft so admin sees feasibility immediately.
  var feasibilityHtml = renderAdminFeasibility(draft, adminDayDraft);

  // One setting: what it is, its box, and the unit.
  var field = function (label, input, unit) {
    return "<label>" + label + "<span>" + input + (unit ? "<i>" + unit + "</i>" : "") + "</span></label>";
  };
  var number = function (i, name, value, min, max) {
    return '<input class="session-input"' + (name === "teachers" ? ' data-teachers="' + i + '"' : "") + ' type="number" min="' + min + '" max="' + max + '" value="' + esc(value) + '" oninput="adminUpdateSession(' + i + ",'" + name + "',this.value)\" />";
  };
  var auto = !adminDayDraft.dayCloseOverride;
  var dayRow =
    '<section class="session-row"><h2>The day</h2><div class="session-fields">' +
    field("Speaking can start from", '<input class="session-input" type="time" value="' + esc(adminDayDraft.dayStart) + '" oninput="adminUpdateDay(\'dayStart\',this.value)" />') +
    field("Speaking ends at", '<input class="session-input" type="time" value="' + esc(adminDayDraft.dayClose) + '" oninput="adminUpdateDay(\'dayClose\',this.value)"' + (auto ? " disabled" : "") + " />") +
    '<label class="session-check"><input type="checkbox" ' + (auto ? "checked" : "") + ' onchange="adminToggleDerivedClose()" /> Work out the end from the last session</label>' +
    "</div></section>";
  var rows = draft
    .map(function (s, i) {
      var speaks = s.speakingEnabled !== false, up = ' oninput="adminUpdateSession(' + i + ",'";
      return '<section class="session-row"><h2>Session ' + (i + 1) +
        '<button type="button" class="ro-btn danger" onclick="adminDeleteSession(' + i + ')"' + (draft.length > 1 ? "" : " disabled") + ">Remove</button></h2>" +
        '<div class="session-fields">' +
        field("Starts at", '<input class="session-input" type="time" value="' + esc(String(s.label).replace(/^(\d):/, "0$1:")) + '"' + up + "label',this.value)\" />") +
        field("Name", '<input class="session-input" type="text" maxlength="12" placeholder="Morning" value="' + esc(s.period || "") + '"' + up + "period',this.value)\" />") +
        field("Seats", number(i, "mainSeats", s.mainSeats, 1, 200)) +
        field("Test lasts", number(i, "mainDuration", s.mainDuration, 15, 600), "min") +
        "</div>" +
        '<label class="session-check"><input type="checkbox" ' + (speaks ? "checked" : "") + ' onchange="adminToggleSessionSpeaking(' + i + ')" /> With speaking</label>' +
        (speaks
          ? '<div class="session-fields">' +
            field("One talk takes", number(i, "speakingDuration", s.speakingDuration, 5, 60), "min") +
            field("Teachers at once", number(i, "teachers", s.teachers, 0, 20)) +
            field("Break around the test", number(i, "bufferMinutes", s.bufferMinutes, 0, 120), "min") +
            "</div>"
          : '<p class="ro-note">Listening and Reading only, without Writing and Speaking.</p>') +
        "</section>";
    })
    .join("");

  return (
    '<div class="admin-panel">' +
    '<div class="admin-title">Sessions</div>' +
    '<p class="ro-note">Speaking times are worked out from these settings. Nothing changes for candidates until you press Save. If a time disappears, or has fewer teachers, whoever does not fit is moved to the nearest free time and told in Telegram. More teachers move nobody.</p>' +
    (seatPlan.ask ? "" : seatPlanHTML()) +
    dayRow +
    rows +
    '<button class="add-session-btn" onclick="adminAddSession()">+ Add session</button>' +
    feasibilityHtml +
    (seatPlan.ask ? seatPlanHTML() : "") +
    '<div id="admin-sessions-status" class="admin-status"></div>' +
    '<div class="actions"' + (seatPlan.ask ? " hidden" : "") + '><button class="btn-primary" onclick="adminSaveSessions()">Save sessions</button>' +
    '<button class="btn-secondary" onclick="adminSessionDraft=null;adminDayDraft=null;render()">Discard changes</button></div>' +
    "</div>"
  );
}

// Compute and render a capacity feasibility report for the admin's draft.
function renderAdminFeasibility(draft, dc) {
  // Convert draft sessions into the runtime shape used by buildSpeakingGrid.
  var sessions = draft.map(function (s) {
    return {
      id: s.id,
      label: s.label,
      mainSeats: Number(s.mainSeats) || 0,
      mainDuration: Number(s.mainDuration) || MAIN_DURATION_DEFAULT,
      bufferMinutes:
        s.bufferMinutes !== undefined
          ? Number(s.bufferMinutes)
          : SPEAKING_GAP_DEFAULT,
      speakingDuration: Number(s.speakingDuration) || SPEAK_DURATION_DEFAULT,
      teachers: Number(s.teachers) || 0,
      speakingEnabled: s.speakingEnabled !== false,
    };
  });
  // Only sessions with speakingEnabled contribute to the speaking grid and the
  // feasibility check. L+R-only sessions are reported for completeness but
  // don't draw against speaking capacity.
  var msSessions = sessions.filter(function (s) {
    return s.speakingEnabled && s.teachers > 0;
  });
  // Day config: honor the override; otherwise derive from sessions using
  // the same extension logic as normalizeDayConfig — so the admin preview
  // matches the day window the student will actually see.
  var dcEff = { dayStart: dc.dayStart, dayClose: dc.dayClose, dayCloseOverride: dc.dayCloseOverride };
  if (!dcEff.dayCloseOverride && sessions.length) {
    var sorted = sessions.slice().sort(function (a, b) {
      return toMin(a.label) - toMin(b.label);
    });
    var lastEnd = 0;
    sorted.forEach(function (s) {
      var dur = Number(s.mainDuration) || MAIN_DURATION_DEFAULT;
      var e = toMin(s.label) + dur;
      if (e > lastEnd) lastEnd = e;
      if (s.speakingEnabled && s.teachers > 0) {
        var sdur = Number(s.speakingDuration) || SPEAK_DURATION_DEFAULT;
        var buf = s.bufferMinutes !== undefined ? Number(s.bufferMinutes) : SPEAKING_GAP_DEFAULT;
        var seatsCount = Number(s.mainSeats) || 0;
        var needed = Math.ceil(seatsCount / Math.max(1, s.teachers)) * sdur + buf + sdur;
        var sessionFire = toMin(s.label) + dur + needed;
        if (sessionFire > lastEnd) lastEnd = sessionFire;
      }
    });
    if (dayConfig.keep) lastEnd = Math.max(lastEnd, toMin(dayConfig.keep));
    dcEff.dayClose = toHHMM(lastEnd);
    if (!dcEff.dayStart) dcEff.dayStart = toHHMM(toMin(sorted[0].label));
  }

  // Validation: teachers and speakingDuration consistency ACROSS MS sessions.
  // L+R-only sessions are deliberately excluded — they have teachers=0 by design.
  var warnings = [];
  if (msSessions.length > 1) {
    var t0 = msSessions[0].teachers;
    var d0 = msSessions[0].speakingDuration;
    var teachersAgree = msSessions.every(function (s) { return s.teachers === t0; });
    var durAgree = msSessions.every(function (s) { return s.speakingDuration === d0; });
    if (!teachersAgree) warnings.push("Teachers count differs between speaking sessions — grid uses the first MS session's value.");
    if (!durAgree) warnings.push("Speaking duration differs between sessions — grid uses the first MS session's value.");
  }

  var grid = buildSpeakingGrid(sessions, dcEff);
  // Per-session reachable seats — only computed for sessions with speaking.
  var teachersPerSlot = msSessions.length ? msSessions[0].teachers : 0;
  var perSession = sessions.map(function (s) {
    if (!s.speakingEnabled || s.teachers <= 0) {
      return { session: s, validSlots: 0, reachable: 0, ok: true, lrOnly: true };
    }
    var validCount = grid.filter(function (g) {
      return g.capacity > 0 && g.blockedByMain.indexOf(s.id) === -1;
    }).length;
    var reachable = validCount * teachersPerSlot;
    var ok = reachable >= s.mainSeats;
    return { session: s, validSlots: validCount, reachable: reachable, ok: ok, lrOnly: false };
  });

  var totalMain = sessions.reduce(function (a, s) { return a + s.mainSeats; }, 0);
  var totalSpeak = grid.filter(function (g) { return g.capacity > 0; }).length * teachersPerSlot;

  var rowsHtml = perSession.map(function (p) {
    if (p.lrOnly) {
      return (
        '<div style="display:flex;justify-content:space-between;font-size:12px;padding:3px 0;color:var(--muted)">' +
        '<span>' + esc(p.session.label) + '</span>' +
        '<span style="font-style:italic">L+R only &middot; ' + p.session.mainSeats + ' main seats</span></div>'
      );
    }
    var color = p.ok ? "#3dbd8b" : "#e05a5a";
    return (
      '<div style="display:flex;justify-content:space-between;font-size:12px;padding:3px 0">' +
      '<span>' + esc(p.session.label) + '</span>' +
      '<span style="color:' + color + '">' +
      p.reachable + ' speaking seats reachable / ' + p.session.mainSeats + ' main' +
      (p.ok ? "" : " &mdash; INSUFFICIENT") +
      '</span></div>'
    );
  }).join("");

  var warnHtml = warnings.map(function (w) {
    return '<div style="font-size:11px;color:#BA7517;margin-top:4px">&#9888; ' + esc(w) + '</div>';
  }).join("");

  var anyBad = perSession.some(function (p) { return !p.ok; });
  var headerColor = anyBad ? "#e05a5a" : "#3dbd8b";

  return (
    '<div id="admin-capacity-preview" style="margin-top:12px;padding:10px 12px;background:rgba(255,255,255,0.03);border:1px solid var(--border);border-radius:8px">' +
    '<div style="font-size:12px;font-weight:600;color:' + headerColor + ';margin-bottom:6px">Capacity preview &mdash; ' +
    totalMain + ' main seats, ' + totalSpeak + ' speaking seats (' + grid.length + ' grid cells)</div>' +
    rowsHtml +
    warnHtml +
    (anyBad
      ? '<div style="font-size:11px;color:#e05a5a;margin-top:6px">Some sessions cannot guarantee a speaking seat for every student. Add teachers, widen the day window, or reduce main seats.</div>'
      : '') +
    '</div>'
  );
}

function adminSwitchTab(tab) {
  adminActiveTab = tab;
  try { sessionStorage.setItem("adminTab", tab); } catch (e) {}
  if (tab === "home") adminHomeTick();
  if (tab === "sessions") {
    adminSessionDraft =
      adminSessionDraft ||
      SLOTS.map(function (s) {
        return {
          id: s.id,
          label: s.label,
          mainSeats: s.mainSeats || getMaxSeats(s.id),
          period: s.period || "",
          mainDuration: Number(s.mainDuration) || MAIN_DURATION_DEFAULT,
          bufferMinutes:
            s.bufferMinutes !== undefined
              ? Number(s.bufferMinutes)
              : SPEAKING_GAP_DEFAULT,
          speakingDuration: Number(s.speakingDuration) || SPEAK_DURATION_DEFAULT,
          teachers: s.teachers !== undefined ? Number(s.teachers) : 0,
          speakingEnabled: s.speakingEnabled !== undefined ? !!s.speakingEnabled : Number(s.teachers) > 0,
        };
      });
    adminDayDraft = adminDayDraft || {
      dayStart: dayConfig.dayStart || "",
      dayClose: dayConfig.dayClose || "",
      dayCloseOverride: !!dayConfig.dayCloseOverride,
    };
  }
  if (tab === "accounts") adminLoadAccounts();
  if (tab === "sessions") { seatPlan.ask = seatPlan.done = null; seatLook(); }
  if (tab === "students") adminLoadStudents();
  if (tab === "results") adminLoadResults();
  if (tab === "candidates") adminLoadCandidates();
  if (tab === "bot") {
    // Load whichever sub-tab is active so the user sees data immediately.
    if (adminBotSubtab === "texts" && !adminBotTexts) adminBotLoadTexts();
    if (adminBotSubtab === "reminders" && !adminPaymentReminder) adminBotLoadPaymentReminder();
    if (adminBotSubtab === "schedules" && !adminBotSchedulesLoaded) adminBotLoadSchedules();
    if (adminBotSubtab === "broadcast" && !adminBotBroadcastHistory) adminBotLoadHistory();
    if (adminBotSubtab === "broadcast" && !adminPreviewRecipientsLoaded) {
      adminLoadStudents();
      adminLoadPreviewRecipients();
    }
    if (adminBotSubtab === "stats") adminBotLoadStats();
    if (adminBotSubtab === "health") adminLoadBotHealth();
    if (adminBotSubtab === "broadcast") broadcastPick();
  } else {
    // Leaving the Bot tab — stop any background polling.
    adminBotStopPolling();
  }
  render();
}

function adminBotSwitchSubtab(sub) {
  adminBotSubtab = sub;
  if (sub === "texts" && !adminBotTexts) adminBotLoadTexts();
  if (sub === "reminders" && !adminPaymentReminder) adminBotLoadPaymentReminder();
  if (sub === "schedules" && !adminBotSchedulesLoaded) adminBotLoadSchedules();
  if (sub === "broadcast" && !adminBotBroadcastHistory) adminBotLoadHistory();
  if (sub === "broadcast" && !adminPreviewRecipientsLoaded) {
    adminLoadStudents();
    adminLoadPreviewRecipients();
  }
  if (sub === "stats") adminBotLoadStats();
  if (sub === "health") adminLoadBotHealth();
  if (sub === "broadcast") broadcastPick();
  if (sub !== "stats") adminBotStopPolling();
  render();
}

var ADMIN_NUMERIC_FIELDS = {
  mainSeats: 1,
  mainDuration: 1,
  bufferMinutes: 1,
  speakingDuration: 1,
  teachers: 1,
};

// Debounced in-place refresh of the capacity preview. We do NOT call render()
// on every keystroke because that destroys/recreates the input element and
// drops focus mid-typing. Instead, only the preview block (id'd above)
// re-renders, which is enough to give the admin live feedback.
var _capacityPreviewTimer = null;
function refreshCapacityPreview() {
  if (_capacityPreviewTimer) clearTimeout(_capacityPreviewTimer);
  _capacityPreviewTimer = setTimeout(function () {
    _capacityPreviewTimer = null;
    if (!adminSessionDraft || !adminDayDraft) return;
    var el = document.getElementById("admin-capacity-preview");
    if (!el) return;
    try {
      el.outerHTML = renderAdminFeasibility(adminSessionDraft, adminDayDraft);
    } catch (e) { /* malformed draft mid-typing — ignore */ }
  }, 150);
}

// The same teachers sit there all day, so their number is one for every session with speaking.
function sameTeachers(n, except) {
  adminSessionDraft.forEach(function (s, i) {
    if (i === except || s.speakingEnabled === false) return;
    s.teachers = n;
    var box = document.querySelectorAll(".session-input[data-teachers]");
    for (var k = 0; k < box.length; k++) if (Number(box[k].dataset.teachers) === i) box[k].value = n;
  });
}

function adminUpdateSession(index, field, value) {
  if (!adminSessionDraft) return;
  if (ADMIN_NUMERIC_FIELDS[field]) {
    if (value === "" || value === null) {
      adminSessionDraft[index][field] = field === "teachers" || field === "bufferMinutes" ? 0 : 1;
    } else {
      adminSessionDraft[index][field] = Number(value);
    }
    if (field === "teachers" && Number(value) > 0) sameTeachers(Number(value), index);
    refreshCapacityPreview();
  } else {
    adminSessionDraft[index][field] = value;
    if (field === "label" || field === "period") refreshCapacityPreview();
  }
}

function adminUpdateDay(field, value) {
  if (!adminDayDraft) return;
  adminDayDraft[field] = value;
  refreshCapacityPreview();
}

// Toggle Speaking enabled/disabled for a single session. This DOES re-render
// since the visible fields below it (teachers / speakingDuration) appear and
// disappear with the toggle — no in-place refresh is possible.
function adminToggleSessionSpeaking(index) {
  if (!adminSessionDraft || !adminSessionDraft[index]) return;
  var s = adminSessionDraft[index];
  s.speakingEnabled = !(s.speakingEnabled !== false); // current OR-defaulted-true → flip
  if (s.speakingEnabled) {
    var other = adminSessionDraft.filter(function (x) { return x !== s && x.speakingEnabled !== false && x.teachers > 0; })[0];
    if (other) s.teachers = other.teachers;
    else if (!s.teachers || s.teachers < 1) s.teachers = 1;
  }
  if (!s.speakingEnabled) s.teachers = 0;
  render();
}
function adminToggleDerivedClose() {
  if (!adminDayDraft) return;
  adminDayDraft.dayCloseOverride = !adminDayDraft.dayCloseOverride;
  if (!adminDayDraft.dayCloseOverride) {
    // Recompute close from sessions
    var sorted = (adminSessionDraft || []).slice().sort(function (a, b) {
      return toMin(a.label) - toMin(b.label);
    });
    var lastEnd = 0;
    sorted.forEach(function (s) {
      var e = toMin(s.label) + (Number(s.mainDuration) || MAIN_DURATION_DEFAULT);
      if (e > lastEnd) lastEnd = e;
    });
    if (lastEnd) adminDayDraft.dayClose = toHHMM(lastEnd);
  }
  render();
}
async function adminSaveRegular() {
  if (!adminRegularDraft) return;
  var statusEl = document.getElementById("admin-sessions-status");
  var btn = document.querySelector(".admin-panel .btn-primary");
  if (btn) { btn.disabled = true; btn.textContent = "Saving…"; }
  try {
    // Read current values from DOM to avoid losing focus-typed edits
    var arrivalEl = document.getElementById("admin-regular-arrival");
    var insEl = document.getElementById("admin-regular-instructions");
    if (arrivalEl && arrivalEl.value) {
      var p = arrivalEl.value.split(/[\-T:]/);
      var d = new Date(+p[0], +p[1] - 1, +p[2], +p[3], +p[4]);
      adminRegularDraft.arrivalAt = isNaN(d.getTime()) ? "" : d.toISOString();
    } else if (arrivalEl) {
      adminRegularDraft.arrivalAt = "";
    }
    if (insEl) adminRegularDraft.instructions = insEl.value;

    await saveRegularConfig(adminRegularDraft);
    regularConfig.arrivalAt = adminRegularDraft.arrivalAt;
    regularConfig.instructions = adminRegularDraft.instructions;
    if (statusEl) { statusEl.textContent = "Event details saved!"; statusEl.className = "admin-status ok"; }
    showToast("Event details saved", "success");
    adminRegularDraft = null;
    setTimeout(render, 800);
  } catch (e) {
    if (statusEl) { statusEl.textContent = "Save failed: " + e.message; statusEl.className = "admin-status err"; }
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Save event details"; }
  }
}

async function adminSetMode(mode) {
  if (mode !== "cdi" && mode !== "regular") return;
  var statusEl = document.getElementById("admin-mode-status");
  if (mode === registrationMode) return;
  if (statusEl) {
    statusEl.textContent = "Saving…";
    statusEl.className = "admin-status";
  }
  try {
    await saveModeConfig(mode);
    registrationMode = mode;
    // After flipping mode, re-derive day config and re-run loadSeats path
    // so the live state matches the new mode without a hard refresh.
    if (mode === "regular") {
      // Reset any stale CDI seat caps so they don't leak into Regular UI.
      // (We don't clear seats — admin may flip back to CDI later.)
    } else {
      // Returning to CDI — re-normalize day window in case it shifted.
      normalizeDayConfig();
    }
    if (statusEl) {
      statusEl.textContent = "Mode updated!";
      statusEl.className = "admin-status ok";
    }
    setTimeout(render, 700);
  } catch (e) {
    if (statusEl) {
      statusEl.textContent = "Save failed: " + e.message;
      statusEl.className = "admin-status err";
    }
  }
}

function adminAddSession() {
  if (!adminSessionDraft) {
    adminSessionDraft = SLOTS.map(function (s) {
      return {
        id: s.id,
        label: s.label,
        mainSeats: s.mainSeats || getMaxSeats(s.id),
        period: s.period || "",
        mainDuration: Number(s.mainDuration) || MAIN_DURATION_DEFAULT,
        bufferMinutes: s.bufferMinutes !== undefined ? Number(s.bufferMinutes) : SPEAKING_GAP_DEFAULT,
        speakingDuration: Number(s.speakingDuration) || SPEAK_DURATION_DEFAULT,
        teachers: s.teachers !== undefined ? Number(s.teachers) : 0,
        speakingEnabled: s.speakingEnabled !== undefined
          ? !!s.speakingEnabled
          : (Number(s.teachers) || 0) > 0,
      };
    });
  }
  var newId = "main_custom_" + Date.now();
  var template = adminSessionDraft[0] || {};

  // Auto-calculate start time for new session based on last session's start time + mainDuration + 2*bufferMinutes
  var nextLabel = "08:00";
  if (adminSessionDraft.length > 0) {
    var lastS = adminSessionDraft[adminSessionDraft.length - 1];
    var lastStart = toMin(lastS.label || "08:00");
    var lastDur = Number(lastS.mainDuration) || MAIN_DURATION_DEFAULT;
    var lastBuf = lastS.bufferMinutes !== undefined ? Number(lastS.bufferMinutes) : SPEAKING_GAP_DEFAULT;
    var calculatedNext = lastStart + lastDur + (2 * lastBuf);
    nextLabel = toHHMM(calculatedNext);
  }

  adminSessionDraft.push({
    id: newId,
    label: nextLabel,
    mainSeats: 10,
    period: "",
    speakingEnabled: template.speakingEnabled !== false,
    mainDuration: Number(template.mainDuration) || MAIN_DURATION_DEFAULT,
    bufferMinutes: template.bufferMinutes !== undefined ? Number(template.bufferMinutes) : SPEAKING_GAP_DEFAULT,
    speakingDuration: Number(template.speakingDuration) || SPEAK_DURATION_DEFAULT,
    teachers: template.teachers !== undefined ? Number(template.teachers) : 0,
  });
  render();
}

function adminDeleteSession(index) {
  if (!adminSessionDraft || adminSessionDraft.length <= 1) return;
  adminSessionDraft.splice(index, 1);
  render();
}

// sure: the admin has seen who will be moved.
async function adminSaveSessions(sure) {
  var draft = adminSessionDraft;
  if (!draft || !draft.length) return;

  var statusEl = document.getElementById("admin-sessions-status");
  for (var i = 0; i < draft.length; i++) {
    var lbl = (draft[i].label || "").trim();
    if (!/^\d{1,2}:\d{2}$/.test(lbl)) {
      if (statusEl) {
        statusEl.textContent = "Session " + (i + 1) + ": time must be HH:MM.";
        statusEl.className = "admin-status err";
      }
      return;
    }
    var seatsVal = Number(draft[i].mainSeats);
    if (!seatsVal || seatsVal < 1 || seatsVal > 200) {
      if (statusEl) {
        statusEl.textContent = "Session " + (i + 1) + ": main seats must be 1–200.";
        statusEl.className = "admin-status err";
      }
      return;
    }
    var mDur = Number(draft[i].mainDuration);
    if (!mDur || mDur < 15) {
      if (statusEl) {
        statusEl.textContent = "Session " + (i + 1) + ": main duration must be ≥ 15 min.";
        statusEl.className = "admin-status err";
      }
      return;
    }
    draft[i].label = lbl;
  }

  var btn = document.querySelector(".admin-panel .btn-primary");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Saving…";
  }

  try {
    var configToSave = draft.map(function (s) {
      var existingSlot = SLOTS.find(function (sl) {
        return sl.id === s.id;
      });
      var speakingEnabled = s.speakingEnabled !== undefined
        ? !!s.speakingEnabled
        : (Number(s.teachers) || 0) > 0;
      return {
        id: s.id,
        label: s.label,
        period: s.period !== undefined ? s.period : existingSlot ? existingSlot.period || "" : "",
        mainSeats: Number(s.mainSeats) || 1,
        mainDuration: Number(s.mainDuration) || MAIN_DURATION_DEFAULT,
        bufferMinutes: s.bufferMinutes !== undefined ? Number(s.bufferMinutes) : SPEAKING_GAP_DEFAULT,
        speakingDuration: Number(s.speakingDuration) || SPEAK_DURATION_DEFAULT,
        teachers: speakingEnabled ? (Number(s.teachers) || 1) : 0,
        speakingEnabled: speakingEnabled,
      };
    });
    // Both in one write: the server moves seats by the new timetable, never by half of it.
    var timetable = { session_config: JSON.stringify(configToSave) }, dd = adminDayDraft;
    if (dd) timetable.session_day_config = JSON.stringify({ dayStart: dd.dayStart, dayClose: dd.dayClose, dayCloseOverride: !!dd.dayCloseOverride });
    if (sure !== true) {
      var plan = await adminApi("seatcheck", { Settings: timetable });
      if (plan.moves.length || plan.stuck.length) {
        seatPlan.ask = plan;
        render();
        var planEl = document.getElementById("seat-plan");
        if (planEl) { planEl.scrollIntoView({ block: "center" }); planEl.focus({ preventScroll: true }); }
        return;
      }
    }
    seatPlan.busy = true;
    if (sure === true) render();
    var savedAs = await saveTimetable(timetable);
    seatPlan.busy = false;
    if (dd) {
      dayConfig.dayStart = dd.dayStart;
      dayConfig.dayClose = dd.dayClose;
      dayConfig.dayCloseOverride = !!dd.dayCloseOverride;
    }
    if (savedAs && savedAs.seats) dayConfig.keep = savedAs.seats.keep || "";

    // Apply to live state before syncing Seats so buildSpeakingGrid uses fresh data.
    SLOTS = configToSave.map(function (s) {
      return {
        id: s.id,
        label: s.label,
        period: s.period || "",
        mainSeats: s.mainSeats,
        mainDuration: s.mainDuration,
        bufferMinutes: s.bufferMinutes,
        speakingDuration: s.speakingDuration,
        teachers: s.teachers,
        speakingEnabled: !!s.speakingEnabled,
      };
    });
    VALID_SLOT_IDS = SLOTS.map(function (s) {
      return s.id;
    });
    normalizeDayConfig();
    configToSave.forEach(function (s) {
      seats["__max__" + s.id] = s.mainSeats;
    });
    // Re-provision Seats sheet with main pools + speaking grid pools.
    await syncSeatsSheet(SLOTS);
    adminSessionDraft = null;
    adminDayDraft = null;

    if (statusEl) {
      statusEl.textContent = "Sessions saved successfully!";
      statusEl.className = "admin-status ok";
    }
    showToast("Sessions saved successfully", "success");
    seatDone(savedAs && savedAs.seats);
    // Re-render sessions tab in-place to reflect updated session list (preserving status msg)
    var rowsContainer = document.querySelector(".admin-panel");
    if (rowsContainer) {
      // Briefly show success then refresh
      adminSaveTimer = setTimeout(function () {
        adminSaveTimer = null;
        var s2 = document.getElementById("admin-sessions-status");
        if (s2) s2.textContent = "";
        render();
      }, 1500);
    }
  } catch (e) {
    seatPlan.busy = false;
    if (seatPlan.ask) { showToast("Save failed: " + (e.message || "check your connection."), "error"); render(); }
    if (statusEl) {
      statusEl.textContent =
        "Save failed: " + (e.message || "check your connection.");
      statusEl.className = "admin-status err";
    }
  } finally {
    var saveBtn = document.querySelector(".admin-panel .btn-primary");
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = "Save sessions";
    }
  }
}
async function adminSaveDates() {
  var inpD = document.getElementById("admin-deadline-input");
  var inpT = document.getElementById("admin-testdate-input");
  var inpC = document.getElementById("admin-cleanup-days-input");
  var statusEl = document.getElementById("admin-save-status");
  
  var btn = document.querySelector(".admin-panel .btn-primary");
  if (btn) { btn.disabled = true; btn.textContent = "Saving…"; }
  
  try {
    // Save Registration Deadline
    if (inpD && inpD.value) {
      var parts = inpD.value.split(/[\-T:]/);
      var localDate = new Date(+parts[0], +parts[1] - 1, +parts[2], +parts[3], +parts[4]);
      var isoString = localDate.toISOString();
      await saveDeadline(isoString);
      deadline = new Date(isoString);
    }
    
    // Save Test Date
    if (inpT && inpT.value) {
      var partsT = inpT.value.split("-");
      var localTestDate = new Date(+partsT[0], +partsT[1] - 1, +partsT[2]); // Midnight local time
      var isoStringT = localTestDate.toISOString();
      await saveTestDate(isoStringT);
      testDate = new Date(isoStringT);
    }

    // Save Cleanup Delay Days
    if (inpC && inpC.value !== "") {
      var valC = parseInt(inpC.value, 10);
      if (!isNaN(valC) && valC >= 0) {
        await saveCleanupDelayDays(valC);
        cleanupDelayDays = valC;
      }
    }
    
    if (statusEl) {
      statusEl.textContent = "Saved.";
      statusEl.className = "admin-status ok";
    }
    setTimeout(function() { render(); }, 1200);
  } catch (e) {
    if (statusEl) {
      statusEl.textContent = "Save failed: " + e.message;
      statusEl.className = "admin-status err";
    }
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Save"; }
  }
}

async function adminClearDates() {
  if (!confirm("Clear the test date and the closing date? Registration stays open without an end, and no reminders are sent.")) return;
  var statusEl = document.getElementById("admin-save-status");
  var btn = document.querySelector(".admin-panel .btn-danger");
  if (btn) { btn.disabled = true; btn.textContent = "Clearing…"; }
  try {
    // Clear both from Cloudflare in 1 batched call
    await fetch(API + "?sheet=Settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: { Settings: { deadline: "", test_date: "" } } })
    });
    
    deadline = null;
    testDate = null;
    if (statusEl) {
      statusEl.textContent = "Both dates are cleared.";
      statusEl.className = "admin-status ok";
    }
    setTimeout(function() { render(); }, 1200);
  } catch (e) {
    if (statusEl) { statusEl.textContent = "Clear failed."; statusEl.className = "admin-status err"; }
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Clear both dates"; }
  }
}

function initTheme() {
  var toggleBtn = document.getElementById("theme-toggle-btn");
  if (!toggleBtn) return;

  function updateIcon(theme) {
    if (theme === "dark") {
      toggleBtn.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
        '<circle cx="12" cy="12" r="5"></circle>' +
        '<line x1="12" y1="1" x2="12" y2="3"></line>' +
        '<line x1="12" y1="21" x2="12" y2="23"></line>' +
        '<line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line>' +
        '<line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line>' +
        '<line x1="1" y1="12" x2="3" y2="12"></line>' +
        '<line x1="21" y1="12" x2="23" y2="12"></line>' +
        '<line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line>' +
        '<line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line>' +
        "</svg>";
    } else {
      toggleBtn.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
        '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>' +
        "</svg>";
    }
  }

  function setTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("theme", theme);
    updateIcon(theme);
  }

  // Initial icon update
  var currentTheme = document.documentElement.getAttribute("data-theme") || "light";
  updateIcon(currentTheme);

  // Toggle on click
  toggleBtn.addEventListener("click", function () {
    var active = document.documentElement.getAttribute("data-theme") || "light";
    var nextTheme = active === "dark" ? "light" : "dark";
    setTheme(nextTheme);
  });

  // Listen to system theme changes (only apply if no user override exists in localStorage)
  var mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
  if (mediaQuery.addEventListener) {
    mediaQuery.addEventListener("change", function (e) {
      if (!localStorage.getItem("theme")) {
        setTheme(e.matches ? "dark" : "light");
      }
    });
  } else if (mediaQuery.addListener) {
    // Fallback for older browsers
    mediaQuery.addListener(function (e) {
      if (!localStorage.getItem("theme")) {
        setTheme(e.matches ? "dark" : "light");
      }
    });
  }
}

// ============================================================
// BOT ADMIN TAB
// ============================================================

function renderBotTabHTML(tabs) {
  var subtabs =
    '<div class="admin-subtabs" role="tablist" aria-label="Bot sections">' +
    BOT_SUBTABS.map(function (t) {
      var active = adminBotSubtab === t.id;
      return '<button class="admin-tab' + (active ? ' active' : '') + '" role="tab" aria-selected="' + active +
        '" aria-controls="admin-bot-body" onclick="adminBotSwitchSubtab(\'' + t.id + '\')">' + t.label + '</button>';
    }).join('') +
    '</div>';

  var body = "";
  if (adminBotSubtab === "texts") body = renderBotTexts();
  else if (adminBotSubtab === "reminders") body = renderBotPaymentReminder();
  else if (adminBotSubtab === "broadcast") body = renderBotBroadcast();
  else if (adminBotSubtab === "schedules") body = renderBotSchedules();
  else if (adminBotSubtab === "stats") body = renderBotStats();
  else if (adminBotSubtab === "health") body = renderBotHealth();

  return (
    '<div class="admin-panel" style="max-width:680px">' +
    '<div class="admin-title">Bot</div>' +
    tabs +
    subtabs +
    '<div id="admin-bot-body" role="tabpanel" aria-label="' +
      esc((BOT_SUBTABS.filter(function (t) { return t.id === adminBotSubtab; })[0] || {}).label || "Bot") + '">' +
    body + '</div>' +
    '</div>'
  );
}

// ---- TEXTS ----
async function adminBotLoadTexts() {
  adminBotTextsLoading = true;
  adminBotTextsError = "";
  render();
  var loaded = {};
  try {
    // Fetch each key — small N, parallel.
    await Promise.all(BOT_TEXT_FIELDS.map(async function (f) {
      try {
        var r = await fetch(API + "/search?sheet=Settings&Key=" + encodeURIComponent(f.key));
        if (r.ok) {
          var rows = await r.json();
          if (rows && rows.length) {
            var v = rows[0].Value !== undefined ? rows[0].Value : rows[0].value;
            if (typeof v === "string" && v.length) loaded[f.key] = v;
          }
        }
      } catch (e) {}
    }));
    adminBotTexts = loaded;
  } catch (e) {
    adminBotTextsError = e.message;
  }
  adminBotTextsLoading = false;
  render();
}

function renderBotTexts() {
  if (adminBotTextsLoading) {
    return '<div style="font-size:12px;color:var(--muted);padding:20px 0;text-align:center">Loading…</div>';
  }
  if (adminBotTextsError) {
    return '<div class="err-banner">' + esc(adminBotTextsError) + '</div>';
  }
  var t = adminBotTexts || {};
  var rows = BOT_TEXT_FIELDS.map(function (f) {
    var val = t[f.key] !== undefined ? t[f.key] : "";
    var placeholder = "Uses built-in default if left empty";
    return (
      '<div style="border:1px solid var(--border);border-radius:8px;padding:12px;margin-bottom:10px">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">' +
      '<label style="font-size:13px;font-weight:600">' + esc(f.label) + '</label>' +
      '<code style="font-size:11px;color:var(--muted)">' + esc(f.key) + '</code>' +
      '</div>' +
      '<textarea id="bot-text-' + f.key + '" class="admin-input" rows="' + f.rows + '" placeholder="' + esc(placeholder) + '" ' +
      'style="font-family:inherit;font-size:13px;resize:vertical;width:100%;box-sizing:border-box">' + esc(val) + '</textarea>' +
      '<div style="display:flex;gap:8px;margin-top:6px">' +
      '<button class="btn-primary" style="margin:0;padding:6px 12px;font-size:12px" onclick="adminBotSaveText(\'' + f.key + '\')">Save</button>' +
      (val ? '<button class="btn-secondary" style="margin:0;padding:6px 12px;font-size:12px" onclick="adminBotResetText(\'' + f.key + '\')">Reset to default</button>' : '') +
      '<span id="bot-text-status-' + f.key + '" class="admin-status" style="font-size:11px"></span>' +
      '</div></div>'
    );
  }).join("");
  return (
    '<div style="font-size:12px;color:var(--muted);margin-bottom:12px">' +
    'Edit the bot\'s static texts. HTML tags like &lt;b&gt;, &lt;i&gt;, &lt;a&gt; are allowed. ' +
    'Leave a field empty to fall back to the built-in default. ' +
    'Tokens: <code>{name}</code> and <code>{when}</code> (today, tomorrow, in 3 days) in the reminder header; <code>{alarm}</code> in reminder tips.' +
    '</div>' + rows
  );
}

async function adminBotSaveText(key) {
  var el = document.getElementById("bot-text-" + key);
  if (!el) return;
  var val = el.value;
  var statusEl = document.getElementById("bot-text-status-" + key);
  if (statusEl) { statusEl.textContent = "Saving…"; statusEl.className = "admin-status"; }
  try {
    var res = await fetch(API + "/Key/" + encodeURIComponent(key) + "?sheet=Settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: { Value: val } }),
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    if (!adminBotTexts) adminBotTexts = {};
    if (val) adminBotTexts[key] = val; else delete adminBotTexts[key];
    if (statusEl) { statusEl.textContent = "✓ Saved"; statusEl.className = "admin-status ok"; }
    showToast("Saved " + key, "success");
  } catch (e) {
    if (statusEl) { statusEl.textContent = "Save failed: " + e.message; statusEl.className = "admin-status err"; }
  }
}

async function adminBotResetText(key) {
  if (!confirm("Clear this override? The bot will fall back to the built-in default text.")) return;
  var el = document.getElementById("bot-text-" + key);
  if (el) el.value = "";
  await adminBotSaveText(key);
  render();
}

// ---- PAYMENT REMINDER ----
// Automatic reminder sent on its own schedule (Settings.payment_reminder).
// The text shown here is the inline override; leaving it equal to the default
// saves an empty override so the built-in template stays in charge.
async function adminBotLoadPaymentReminder() {
  adminPaymentReminderLoading = true;
  adminPaymentReminderError = "";
  render();
  try {
    var res = await fetch(API + "/admin/payment-reminder", {
      headers: { },
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    var data = await res.json();
    adminPaymentReminder = {
      enabled: data.enabled === true,
      hoursBefore: Number(data.hoursBefore) || 48,
      text: typeof data.text === "string" ? data.text : "",
      defaultText: typeof data.defaultText === "string" ? data.defaultText : "",
      firedFor: data.firedFor || "",
      last: data.last || null,
      testDate: data.testDate || "",
    };
  } catch (e) {
    adminPaymentReminderError = e.message;
  }
  adminPaymentReminderLoading = false;
  render();
}

function paymentReminderStateLine(r) {
  var testDate = r.testDate ? String(r.testDate).slice(0, 10) : "";
  if (!r.enabled) return "Off — no automatic payment reminder is sent.";
  var line = "On — sends " + r.hoursBefore + " hours before the test date" +
    (testDate ? " (" + testDate + ")" : " (no test date set yet)");
  if (testDate && r.firedFor && String(r.firedFor).slice(0, 10) === testDate) {
    line += ". Already sent for this test date.";
  } else if (!testDate) {
    line += ". Set the test date under Settings for it to fire.";
  }
  return line + ".";
}

function adminBotPaymentRefreshStateLine() {
  var el = document.getElementById("pm-state");
  if (el && adminPaymentReminder) el.textContent = paymentReminderStateLine(adminPaymentReminder);
}

function renderBotPaymentReminder() {
  if (adminPaymentReminderLoading && !adminPaymentReminder) {
    return '<div style="font-size:12px;color:var(--muted);padding:20px 0;text-align:center">Loading…</div>';
  }
  if (adminPaymentReminderError) {
    return '<div class="err-banner" role="alert">' + esc(adminPaymentReminderError) + '</div>' +
      '<button class="btn-secondary" style="margin-top:8px;padding:8px 14px;font-size:12px" onclick="adminBotLoadPaymentReminder()">Retry</button>';
  }
  var r = adminPaymentReminder;
  if (!r) {
    return '<div style="font-size:12px;color:var(--muted);padding:20px 0;text-align:center">Loading…</div>';
  }
  var lastHtml = "";
  if (r.last && r.last.at) {
    lastHtml = '<div style="font-size:12px;color:var(--muted);margin-top:10px">Last send: ' +
      esc(String(r.last.at).slice(0, 16).replace("T", " ")) + " UTC · " +
      (Number(r.last.sent) || 0) + " sent · " + (Number(r.last.failed) || 0) + " failed" +
      (r.last.unlinked ? " · " + (Number(r.last.unlinked) || 0) + " not linked to the bot" : "") +
      "</div>";
  }
  return (
    '<div style="border:1px solid var(--border);border-radius:8px;padding:12px;margin-bottom:12px">' +
    '<div style="display:flex;align-items:center;gap:10px">' +
    '<input type="checkbox" id="pm-enabled" style="width:18px;height:18px;flex:none" ' +
    (r.enabled ? "checked" : "") +
    ' onchange="adminPaymentReminder.enabled=this.checked;adminBotPaymentRefreshStateLine()" />' +
    '<label for="pm-enabled" style="font-size:13px;font-weight:600;margin:0">Send payment reminders automatically</label>' +
    "</div>" +
    '<p id="pm-state" style="font-size:12px;color:var(--muted);margin:6px 0 10px">' +
    esc(paymentReminderStateLine(r)) + "</p>" +
    '<label for="pm-hours" style="display:block;font-size:12px;font-weight:500;color:var(--muted);margin-bottom:4px">Hours before the test date (1–720)</label>' +
    '<input type="number" id="pm-hours" class="admin-input" min="1" max="720" inputmode="numeric" ' +
    'value="' + (Number(r.hoursBefore) || 48) + '" style="max-width:160px" ' +
    'oninput="adminPaymentReminder.hoursBefore=+this.value;adminBotPaymentRefreshStateLine()" />' +
    "</div>" +
    '<label for="pm-text" style="display:block;font-size:13px;font-weight:600;margin-bottom:4px">Message text</label>' +
    '<p style="font-size:12px;color:var(--muted);margin:0 0 6px">' +
    "HTML tags like &lt;b&gt; are allowed. Tokens: <code>{name}</code> <code>{cn}</code> " +
    "<code>{test_date}</code> <code>{session}</code> <code>{main_time}</code> <code>{speak_time}</code>. " +
    "Leave it as the built-in default to keep following future template changes.</p>" +
    '<textarea id="pm-text" class="admin-input" rows="9" ' +
    'style="font-family:inherit;font-size:13px;resize:vertical;width:100%;box-sizing:border-box" ' +
    'oninput="adminPaymentReminder.text=this.value">' + esc(r.text || r.defaultText || "") + "</textarea>" +
    '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px">' +
    '<button class="btn-primary" style="margin:0;padding:9px 16px;font-size:13px" onclick="adminBotSavePaymentReminder()">Save settings</button>' +
    '<button class="btn-secondary" style="margin:0;padding:9px 16px;font-size:13px" onclick="adminBotSendPaymentReminderTest()">Send test to me</button>' +
    '<button class="btn-secondary" style="margin:0;padding:9px 16px;font-size:13px" onclick="adminBotSendPaymentReminderNow()">Send to all linked now</button>' +
    "</div>" +
    '<div id="pm-status" class="admin-status" role="status" aria-live="polite"></div>' +
    lastHtml
  );
}

function adminBotPaymentStatus(msg, kind) {
  var el = document.getElementById("pm-status");
  if (!el) return;
  el.textContent = msg;
  el.className = "admin-status" + (kind ? " " + kind : "");
}

async function adminBotSavePaymentReminder() {
  var r = adminPaymentReminder;
  if (!r || adminPaymentReminderSaving) return;
  var hours = Number(r.hoursBefore);
  if (!isFinite(hours) || hours < 1 || hours > 720) {
    adminBotPaymentStatus("Lead time must be between 1 and 720 hours.", "err");
    return;
  }
  // Saving the untouched default as "" keeps the built-in template live.
  var text = String(r.text === undefined ? "" : r.text).trim();
  if (text === String(r.defaultText || "").trim()) text = "";
  adminPaymentReminderSaving = true;
  adminBotPaymentStatus("Saving…");
  try {
    var res = await fetch(API + "/admin/payment-reminder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: r.enabled, hoursBefore: hours, text: text }),
    });
    var data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "HTTP " + res.status);
    r.enabled = data.enabled === true;
    r.hoursBefore = Number(data.hoursBefore) || hours;
    r.text = typeof data.text === "string" && data.text ? data.text : "";
    adminPaymentReminderSaving = false;
    render();
    adminBotPaymentStatus("✓ Saved", "ok");
  } catch (e) {
    adminPaymentReminderSaving = false;
    adminBotPaymentStatus("Save failed: " + e.message, "err");
  }
}

async function adminBotSendPaymentReminderTest() {
  adminBotPaymentStatus("Sending test to your Telegram…");
  try {
    var res = await fetch(API + "/admin/payment-reminder/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    var data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "HTTP " + res.status);
    adminBotPaymentStatus("✓ Test sent to your Telegram (uses the saved settings).", "ok");
  } catch (e) {
    adminBotPaymentStatus("Test failed: " + e.message, "err");
  }
}

async function adminBotSendPaymentReminderNow() {
  if (!confirm("Send the payment reminder to every candidate linked to the bot right now?")) return;
  adminBotPaymentStatus("Sending…");
  try {
    var res = await fetch(API + "/admin/payment-reminder/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    var data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "HTTP " + res.status);
    if (adminPaymentReminder) {
      adminPaymentReminder.last = {
        at: new Date().toISOString(),
        sent: data.sent,
        failed: data.failed,
        unlinked: data.unlinked,
      };
    }
    adminBotPaymentStatus(
      "✓ " + (Number(data.sent) || 0) + " sent · " + (Number(data.failed) || 0) + " failed" +
      (data.unlinked ? " · " + (Number(data.unlinked) || 0) + " not linked to the bot" : ""),
      "ok"
    );
  } catch (e) {
    adminBotPaymentStatus("Send failed: " + e.message, "err");
  }
}

// ---- BROADCAST ----
async function adminBotLoadHistory() {
  try {
    var res = await fetch(API + "/admin/broadcasts");
    if (res.ok) adminBotBroadcastHistory = await res.json();
  } catch (e) {
    adminBotBroadcastHistory = [];
  }
  render();
}

function renderBotBroadcast() {
  var bcast = adminBotActiveBroadcast;
  var inFlight = bcast && bcast.status !== "done";

  var progressHtml = "";
  if (bcast) {
    var pct = bcast.recipients && bcast.recipients.length
      ? Math.round((bcast.cursor / bcast.recipients.length) * 100)
      : 0;
    var failedHtml = "";
    if (bcast.failed && bcast.failed.length) {
      failedHtml =
        '<div style="font-size:11px;color:#e05a5a;margin-top:6px">' +
        bcast.failed.length + ' failed: ' +
        bcast.failed.slice(0, 3).map(function (f) { return esc(String(f.chatId)); }).join(", ") +
        (bcast.failed.length > 3 ? '…' : '') +
        '</div>' +
        '<button class="btn-secondary" style="margin-top:6px;padding:6px 12px;font-size:12px" onclick="adminBotRetryFailed()">Retry failed (' + bcast.failed.length + ')</button>';
    }
    progressHtml =
      '<div style="border:1px solid var(--border);border-radius:8px;padding:12px;margin-bottom:14px">' +
      '<div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:6px">' +
      '<span>Status: <b>' + esc(bcast.status) + '</b></span>' +
      '<span>' + bcast.sent.length + ' sent · ' + bcast.failed.length + ' failed · ' + bcast.recipients.length + ' total</span>' +
      '</div>' +
      '<div style="height:6px;background:var(--border);border-radius:3px;overflow:hidden">' +
      '<div style="width:' + pct + '%;height:100%;background:var(--primary);transition:width .3s"></div>' +
      '</div>' +
      failedHtml +
      '</div>';
  }

  var historyHtml = "";
  if (adminBotBroadcastHistory && adminBotBroadcastHistory.length) {
    historyHtml = '<div style="font-size:11px;font-weight:600;color:var(--muted);margin:14px 0 6px;letter-spacing:.05em;text-transform:uppercase">Recent broadcasts</div>';
    historyHtml += adminBotBroadcastHistory.map(function (h) {
      return (
        '<div style="font-size:12px;padding:8px 10px;border:1px solid var(--border);border-radius:6px;margin-bottom:6px">' +
        '<div style="display:flex;justify-content:space-between"><span><b>' + esc(h.status) + '</b> · ' + h.sent + '/' + h.recipientCount + ' sent' + (h.failed ? ' · ' + h.failed + ' failed' : '') + '</span>' +
        '<span style="color:var(--muted);font-size:11px">' + esc(String(h.createdAt).slice(0, 16).replace('T', ' ')) + '</span></div>' +
        '<div style="font-size:11px;color:var(--muted);margin-top:3px">' + esc(h.text) + '</div>' +
        '</div>'
      );
    }).join("");
  }

  var recipientsHtml = renderPreviewRecipientsPicker();

  return (
    '<div style="font-size:12px;color:var(--muted);margin-bottom:10px">' +
    'Write one message and choose who receives it. HTML tags such as &lt;b&gt; are allowed.' +
    '</div>' + broadcastAudienceHTML() +
    '<textarea id="bot-broadcast-text" class="admin-input" rows="6" placeholder="Type your message…" ' +
    'style="font-family:inherit;font-size:13px;resize:vertical;width:100%;box-sizing:border-box" ' +
    'oninput="adminBotBroadcastText=this.value">' + esc(adminBotBroadcastText) + '</textarea>' +
    '<div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">' +
    '<button class="btn-secondary" style="margin:0;padding:8px 14px;font-size:12px" onclick="adminBotBroadcastPreview()">Preview to me only</button>' +
    '<button class="btn-primary" style="margin:0;padding:8px 14px;font-size:12px" onclick="adminBotBroadcastSend()" ' + (inFlight ? 'disabled' : '') + '>Send</button>' +
    '<span id="bot-broadcast-status" class="admin-status" style="font-size:11px;align-self:center"></span>' +
    '</div>' +
    recipientsHtml +
    '<div style="margin-top:14px">' + progressHtml + '</div>' +
    historyHtml
  );
}

// Chosen candidates also receive the admin's preview messages, so a broadcast
// can be sanity-checked by real recipients before it goes to everyone.
function renderPreviewRecipientsPicker() {
  var selected = adminPreviewRecipients || [];
  var header =
    '<div style="font-size:11px;font-weight:600;color:var(--muted);margin:18px 0 6px;letter-spacing:.05em;text-transform:uppercase">Preview receivers</div>' +
    '<div style="font-size:12px;color:var(--muted);margin-bottom:8px">' +
    'These candidates also get every preview you send, alongside your own Telegram. ' +
    '<b>' + selected.length + '</b> selected.' +
    '</div>';
  if (adminStudents === null) {
    return header +
      '<div style="font-size:12px;color:var(--muted);padding:8px 0">Loading candidates…</div>';
  }
  if (!adminStudents.length) {
    return header +
      '<div style="font-size:12px;color:var(--muted);padding:8px 0">No registrations yet.</div>';
  }
  var rows = adminStudents.map(function (r) {
    var cn = String(r.CandidateNumber || r.candidatenumber || "").trim();
    if (!cn) return "";
    var name = String(r.Name || r.name || "—");
    var checked = selected.indexOf(cn) !== -1 ? " checked" : "";
    return (
      '<label style="display:flex;align-items:center;gap:8px;padding:6px 2px;border-bottom:1px dashed var(--border);font-size:12px;cursor:pointer">' +
      '<input type="checkbox" value="' + esc(cn) + '"' + checked + ' onchange="adminTogglePreviewRecipient(this)"/>' +
      '<span style="flex:1">' + esc(name) + '</span>' +
      '<span style="color:var(--muted);font-variant-numeric:tabular-nums">' + esc(cn) + '</span>' +
      '</label>'
    );
  }).join("");
  return (
    header +
    '<div style="max-height:220px;overflow-y:auto;border:1px solid var(--border);border-radius:8px;padding:4px 10px;margin-bottom:8px">' + rows + '</div>' +
    '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">' +
    '<button class="btn-secondary" style="margin:0;padding:7px 14px;font-size:12px" onclick="adminSavePreviewRecipients()">' + (adminPreviewRecipientsSaving ? "Saving…" : "Save receivers") + '</button>' +
    '<span id="bot-preview-status" class="admin-status" style="font-size:11px"></span>' +
    '</div>'
  );
}

function adminTogglePreviewRecipient(el) {
  var cn = String(el.value);
  adminPreviewRecipients = adminPreviewRecipients || [];
  var idx = adminPreviewRecipients.indexOf(cn);
  if (el.checked && idx === -1) adminPreviewRecipients.push(cn);
  if (!el.checked && idx !== -1) adminPreviewRecipients.splice(idx, 1);
}

async function adminLoadPreviewRecipients() {
  try {
    var res = await fetch(API + "/admin/broadcast-preview-recipients", {
      headers: { },
    });
    if (res.ok) {
      var data = await res.json();
      if (data && Array.isArray(data.recipients)) {
        adminPreviewRecipients = data.recipients.map(String);
      }
    }
  } catch (e) {
    /* leave the previous selection in place */
  }
  adminPreviewRecipientsLoaded = true;
  render();
}

async function adminSavePreviewRecipients() {
  if (adminPreviewRecipientsSaving) return;
  adminPreviewRecipientsSaving = true;
  var statusEl = document.getElementById("bot-preview-status");
  if (statusEl) { statusEl.textContent = "Saving…"; statusEl.className = "admin-status"; }
  try {
    var res = await fetch(API + "/admin/broadcast-preview-recipients", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recipients: adminPreviewRecipients || [] }),
    });
    var data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "HTTP " + res.status);
    adminPreviewRecipients = (data.recipients || []).map(String);
    adminPreviewRecipientsSaving = false;
    render();
    var fresh = document.getElementById("bot-preview-status");
    if (fresh) { fresh.textContent = "✓ Saved"; fresh.className = "admin-status ok"; }
  } catch (e) {
    adminPreviewRecipientsSaving = false;
    var el = document.getElementById("bot-preview-status");
    if (el) { el.textContent = "Save failed: " + e.message; el.className = "admin-status err"; }
  }
}

async function adminBotBroadcastPreview() {
  var txt = String(adminBotBroadcastText || "").trim();
  if (!txt) { showToast("Type a message first", "info"); return; }
  var statusEl = document.getElementById("bot-broadcast-status");
  if (statusEl) { statusEl.textContent = "Sending preview…"; statusEl.className = "admin-status"; }
  try {
    var res = await fetch(API + "/admin/broadcast/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: txt }),
    });
    var data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "HTTP " + res.status);
    if (statusEl) { statusEl.textContent = "✓ Preview sent to your Telegram"; statusEl.className = "admin-status ok"; }
  } catch (e) {
    if (statusEl) { statusEl.textContent = "Preview failed: " + e.message; statusEl.className = "admin-status err"; }
  }
}

async function adminBotBroadcastSend() {
  var txt = String(adminBotBroadcastText || "").trim();
  if (!txt) { showToast("Type a message first", "info"); return; }
  // Confirm-with-count step.
  var count = 0;
  try {
    var pr = await fetch(API + "/admin/broadcast-preview-count?audience=" + encodeURIComponent(JSON.stringify(adminBotBroadcastAudience)));
    if (pr.ok) { var pd = await pr.json(); count = pd.count || 0; }
  } catch (e) {}
  if (!confirm("Send this message to " + count + " Telegram chats?")) return;
  var statusEl = document.getElementById("bot-broadcast-status");
  if (statusEl) { statusEl.textContent = "Starting…"; statusEl.className = "admin-status"; }
  try {
    var res = await fetch(API + "/admin/broadcast", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: txt, audience: adminBotBroadcastAudience }),
    });
    var data = await res.json();
    if (!res.ok) throw new Error(data.error || "HTTP " + res.status);
    adminBotActiveBroadcastId = data.id;
    adminBotBroadcastText = "";
    if (statusEl) { statusEl.textContent = "Queued " + data.recipients + " recipients"; statusEl.className = "admin-status ok"; }
    adminBotStartPolling();
    adminBotLoadHistory();
  } catch (e) {
    if (statusEl) { statusEl.textContent = "Send failed: " + e.message; statusEl.className = "admin-status err"; }
  }
}

async function adminBotRetryFailed() {
  if (!adminBotActiveBroadcastId) return;
  try {
    var res = await fetch(API + "/admin/broadcast/" + adminBotActiveBroadcastId + "/retry-failed", {
      method: "POST",
      headers: { },
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    adminBotStartPolling();
    showToast("Retry queued", "success");
  } catch (e) {
    showToast("Retry failed: " + e.message, "error");
  }
}

function adminBotStartPolling() {
  adminBotBroadcastPolling = true;
  (function tick() {
    if (!adminBotBroadcastPolling || !adminBotActiveBroadcastId) return;
    fetch(API + "/admin/broadcast/" + adminBotActiveBroadcastId)
      .then(function (r) { return r.json(); })
      .then(function (rec) {
        adminBotActiveBroadcast = rec;
        if (adminBotSubtab === "broadcast" && adminActiveTab === "bot") render();
        if (rec && rec.status !== "done") {
          setTimeout(tick, 2000);
        } else {
          adminBotBroadcastPolling = false;
          adminBotLoadHistory();
        }
      })
      .catch(function () { setTimeout(tick, 4000); });
  })();
}

function adminBotStopPolling() {
  adminBotBroadcastPolling = false;
  if (adminBotStatsTimer) { clearInterval(adminBotStatsTimer); adminBotStatsTimer = null; }
}

// ---- SCHEDULES ----
async function adminBotLoadSchedules() {
  try {
    var res = await fetch(API + "/search?sheet=Settings&Key=bot_schedules");
    if (res.ok) {
      var rows = await res.json();
      if (rows && rows.length) {
        try {
          adminBotSchedules = JSON.parse(rows[0].Value || rows[0].value || "[]");
        } catch (e) { adminBotSchedules = []; }
      } else {
        adminBotSchedules = [];
      }
    }
  } catch (e) {
    adminBotSchedulesError = e.message;
  }
  if (!Array.isArray(adminBotSchedules) || !adminBotSchedules.length) {
    adminBotSchedules = [{ id: "default", label: "Day-before reminder", hoursBeforeTest: 9, templateKey: "reminder", active: true }];
  }
  adminBotSchedulesLoaded = true;
  render();
}

function renderBotSchedules() {
  if (!adminBotSchedulesLoaded) {
    return '<div style="font-size:12px;color:var(--muted);padding:20px 0;text-align:center">Loading…</div>';
  }
  if (adminBotSchedulesError) {
    return '<div class="err-banner">' + esc(adminBotSchedulesError) + '</div>';
  }
  var rows = adminBotSchedules.map(function (s, i) {
    return (
      '<div class="session-row" style="flex-direction:column;align-items:stretch;margin-bottom:8px">' +
      '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">' +
      '<input class="session-input" type="text" placeholder="Label" value="' + esc(s.label || "") + '" oninput="adminBotUpdateSched(' + i + ",'label',this.value)\" style=\"flex:1;min-width:140px\" />" +
      '<input class="session-input" type="number" min="0" max="168" value="' + (s.hoursBeforeTest || 0) + '" oninput="adminBotUpdateSched(' + i + ",'hoursBeforeTest',+this.value)\" style=\"width:64px\" />" +
      '<span style="font-size:11px;color:var(--muted)">h before test</span>' +
      '<label style="display:flex;align-items:center;gap:6px;font-size:11px;color:var(--muted)"><input type="checkbox" ' + (s.active ? "checked" : "") + ' onchange="adminBotUpdateSched(' + i + ",'active',this.checked)\" /> active</label>" +
      '<button class="session-del" onclick="adminBotDeleteSched(' + i + ')" ' + (adminBotSchedules.length > 1 ? "" : "disabled") + '>&#215;</button>' +
      '</div></div>'
    );
  }).join("");

  return (
    '<div style="font-size:12px;color:var(--muted);margin-bottom:12px">' +
    'Each active line sends the reminder once, this many hours before the test day begins at midnight. For example, 9 hours means 15:00 the day before.' +
    '</div>' +
    rows +
    '<button class="add-session-btn" onclick="adminBotAddSched()">+ Add schedule</button>' +
    '<div class="ro-tools" style="margin-top:12px"><button class="ro-btn" onclick="adminSendReminders(true)">Send me a sample</button>' +
    '<button class="ro-btn" onclick="adminSendReminders(false)">Send the reminder now</button></div>' +
    '<div id="bot-schedules-status" class="admin-status"></div>' +
    '<button class="btn-primary" style="margin-top:12px" onclick="adminBotSaveSchedules()">Save schedules</button>' +
    '<button class="btn-secondary" onclick="adminBotSchedules=null;adminBotSchedulesLoaded=false;adminBotLoadSchedules()">Discard changes</button>'
  );
}
function adminBotUpdateSched(i, field, value) {
  if (!adminBotSchedules || !adminBotSchedules[i]) return;
  adminBotSchedules[i][field] = value;
  if (field === "active") render();
}
function adminBotAddSched() {
  if (!adminBotSchedules) adminBotSchedules = [];
  adminBotSchedules.push({
    id: "s" + Date.now().toString(36),
    label: "New reminder",
    hoursBeforeTest: 1,
    templateKey: "reminder",
    active: true,
  });
  render();
}
function adminBotDeleteSched(i) {
  if (!adminBotSchedules || adminBotSchedules.length <= 1) return;
  adminBotSchedules.splice(i, 1);
  render();
}
async function adminBotSaveSchedules() {
  var statusEl = document.getElementById("bot-schedules-status");
  if (statusEl) { statusEl.textContent = "Saving…"; statusEl.className = "admin-status"; }
  try {
    var res = await fetch(API + "/Key/bot_schedules?sheet=Settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: { Value: JSON.stringify(adminBotSchedules) } }),
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    if (statusEl) { statusEl.textContent = "✓ Saved"; statusEl.className = "admin-status ok"; }
    showToast("Schedules saved", "success");
  } catch (e) {
    if (statusEl) { statusEl.textContent = "Save failed: " + e.message; statusEl.className = "admin-status err"; }
  }
}

// ---- STATS ----
async function adminBotLoadStats() {
  adminBotStatsLoading = true;
  adminBotStatsError = "";
  render();
  try {
    var res = await fetch(API + "/admin/bot-stats");
    if (!res.ok) throw new Error("HTTP " + res.status);
    adminBotStats = await res.json();
  } catch (e) {
    adminBotStatsError = e.message;
  }
  adminBotStatsLoading = false;
  // Refresh every 30 seconds while user stays on the Stats tab.
  if (adminBotStatsTimer) clearInterval(adminBotStatsTimer);
  if (adminBotSubtab === "stats" && adminActiveTab === "bot") {
    adminBotStatsTimer = setInterval(function () {
      if (adminBotSubtab === "stats" && adminActiveTab === "bot") {
        adminBotLoadStats();
      } else {
        clearInterval(adminBotStatsTimer);
        adminBotStatsTimer = null;
      }
    }, 30000);
  }
  render();
}

function renderBotStats() {
  if (adminBotStatsLoading && !adminBotStats) {
    return '<div style="font-size:12px;color:var(--muted);padding:20px 0;text-align:center">Loading…</div>';
  }
  if (adminBotStatsError) {
    return '<div class="err-banner">' + esc(adminBotStatsError) + '</div>';
  }
  var s = adminBotStats || {};
  function row(label, val, color) {
    return '<div style="display:flex;justify-content:space-between;font-size:13px;padding:6px 0;border-bottom:1px dashed var(--border)">' +
      '<span style="color:var(--muted)">' + esc(label) + '</span>' +
      '<span style="font-weight:600;' + (color ? "color:" + color : "") + '">' + esc(val) + '</span></div>';
  }
  var lb = s.lastBroadcast;
  var lbText = lb
    ? lb.sent + ' sent / ' + lb.recipients + ' (' + lb.status + ') · ' + String(lb.createdAt).slice(0, 16).replace('T', ' ')
    : 'None yet';
  var ns = s.nextScheduledSend;
  var nsText = ns
    ? ns.label + ' — ' + new Date(ns.fireAt).toLocaleString('en-GB', { timeZone: 'Asia/Tashkent', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })
    : 'No active schedules / no test date';
  return (
    '<div style="font-size:12px;color:var(--muted);margin-bottom:12px">Live stats — refreshes every 30s.</div>' +
    row('Total registrations', s.totalRegistrations || 0) +
    row('Linked to Telegram', s.linkedCount || 0, '#3dbd8b') +
    row('Not linked', s.unlinkedCount || 0, (s.unlinkedCount > 0 ? '#BA7517' : '')) +
    row('Last broadcast', lbText) +
    row('Next scheduled send', nsText) +
    row('Last reminder fired', s.reminderSent || 'Never') +
    (s.lastCronError
      ? '<div style="margin-top:10px;padding:8px 10px;background:#FCEBEB;border:1px solid #F09595;border-radius:6px;font-size:11px;color:#791F1F">⚠ Last cron error: ' + esc(s.lastCronError) + '</div>'
      : '') +
    '<button class="btn-secondary" style="margin-top:14px;padding:6px 14px;font-size:12px" onclick="adminBotLoadStats()">Refresh now</button>'
  );
}

initTheme();
loadSeats();

// ============================================================
// RESULTS (#/history) — an old address. The page is /results; the bot knows whose phone
// number it is talking to. A number and phone typed here could be anybody's.
// ============================================================
function historyScoreCell(v) {
  return '<td style="padding:8px;text-align:center">' + esc(v == null || v === "" ? "-" : v) + "</td>";
}

function historyTableHTML(rows, showNumber) {
  var html = '<div style="overflow-x:auto"><table class="results-table" style="width:100%;border-collapse:collapse;font-size:13px">' +
    '<thead><tr style="border-bottom:2px solid var(--border);text-align:left;color:var(--muted)">' +
    '<th style="padding:8px">Date</th><th style="padding:8px">Test</th>' +
    (showNumber ? '<th style="padding:8px">Candidate No</th>' : "") +
    '<th style="padding:8px;text-align:center">L</th><th style="padding:8px;text-align:center">R</th>' +
    '<th style="padding:8px;text-align:center">W</th><th style="padding:8px;text-align:center">S</th>' +
    '<th style="padding:8px;text-align:center">Overall</th></tr></thead><tbody>';
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var d = Date.parse(r.date);
    html += '<tr style="border-bottom:1px solid var(--border)">' +
      '<td style="padding:8px;white-space:nowrap">' + esc(isFinite(d) ? new Date(d).toLocaleDateString() : r.date || "-") + "</td>" +
      '<td style="padding:8px;font-weight:600">' + esc(r.test) + "</td>" +
      (showNumber ? '<td style="padding:8px"><code>' + esc(r.candidateNumber) + "</code></td>" : "") +
      historyScoreCell(r.listening) + historyScoreCell(r.reading) + historyScoreCell(r.writing) +
      historyScoreCell(r.speaking) +
      '<td style="padding:8px;text-align:center;font-weight:700;color:var(--accent)">' + esc(r.overall || "-") + "</td></tr>";
  }
  return html + "</tbody></table></div>";
}

function renderHistory() {
  return '<p class="lead">You see your bands with your candidate number and phone. The result document is in our Telegram bot.</p>' +
    '<div class="actions"><a class="btn-primary" href="/results">Open the results page</a></div>' +
    '<div class="manage-acts" style="margin-top:20px"><a class="btn-secondary" href="https://t.me/ajmockbot?start=results" target="_blank" rel="noopener">Open Telegram</a>' +
    '<button class="btn-secondary" onclick="step=homeStep();render()">Back to registration</button></div>';
}

// ============================================================
// ADMIN: CANDIDATES — who took which test, scores over time, tests left.
// ============================================================
var adminCandidates = null;
var adminCandidatesLoading = false;
var adminCandidatesError = "";
var adminCandidatesFilter = "";
var adminCandidatesOpen = {};

async function adminLoadCandidates() {
  adminCandidatesLoading = true;
  adminCandidatesError = "";
  render();
  try {
    var res = await fetch("/api/admin/candidates");
    var data = await res.json().catch(function () { return null; });
    if (res.ok && data && data.ok) adminCandidates = data;
    else adminCandidatesError = "Could not load candidates (" + res.status + ").";
  } catch (e) {
    adminCandidatesError = "No connection.";
  }
  adminCandidatesLoading = false;
  render();
}

function adminToggleCandidate(key) {
  adminCandidatesOpen[key] = !adminCandidatesOpen[key];
  render();
}

function renderCandidatesTabHTML(tabs) {
  var html = '<div class="admin-panel" style="max-width:900px"><div class="admin-title">Candidates and tests taken</div>' + tabs;
  html += '<div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px">' +
    '<input id="candidates-q" class="student-search" type="text" placeholder="Search by name, phone or candidate number..." value="' + esc(adminCandidatesFilter) + '" oninput="adminCandidatesFilter=this.value;render()" style="flex:1;min-width:220px" />' +
    '<button class="btn-secondary" onclick="adminLoadCandidates()" style="padding:6px 12px;font-size:12px">Refresh</button></div>';
  if (adminCandidatesLoading && !adminCandidates) return html + '<div style="padding:24px;color:var(--muted)">Loading…</div></div>';
  if (adminCandidatesError) html += '<div class="err-banner">' + esc(adminCandidatesError) + "</div>";
  if (!adminCandidates) return html + "</div>";

  var d = adminCandidates;
  html += '<div style="font-size:12px;color:var(--muted);margin-bottom:10px">Tests are handed out automatically: an unseen test while any remain, otherwise the one taken longest ago that is not among the candidate\'s last ' + esc(d.window) + " tests.</div>";
  if (d.tests && d.tests.length) {
    html += '<details style="margin-bottom:14px"><summary style="cursor:pointer;font-weight:600">Test bank (' + d.tests.length + " tests)</summary>" +
      '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px">';
    for (var t = 0; t < d.tests.length; t++) {
      html += '<span style="border:1px solid var(--border);border-radius:999px;padding:3px 10px;font-size:12px">' + esc(d.tests[t].title) + " · " + d.tests[t].taken + " taken</span>";
    }
    html += "</div></details>";
  }
  var q = adminCandidatesFilter.trim().toLowerCase();
  var people = d.people.filter(function (p) {
    if (!q) return true;
    return (String(p.name).toLowerCase().indexOf(q) >= 0) || (String(p.phone).indexOf(q.replace(/\D/g, "") || "\u0000") >= 0) ||
      p.numbers.some(function (n) { return n.indexOf(q) >= 0; });
  });
  if (!people.length) return html + '<div style="padding:18px;color:var(--muted)">No candidates found.</div></div>';
  for (var i = 0; i < people.length; i++) {
    var p = people[i];
    var key = p.phone || p.numbers.join(",");
    var open = !!adminCandidatesOpen[key];
    var overall = p.stats && p.stats.Overall ? " · overall avg " + p.stats.Overall.average : "";
    html += '<div style="border:1px solid var(--border);border-radius:10px;margin-bottom:8px">' +
      '<button type="button" onclick="adminToggleCandidate(\'' + esc(key).replace(/'/g, "") + '\')" style="all:unset;cursor:pointer;display:flex;justify-content:space-between;gap:10px;width:100%;box-sizing:border-box;padding:10px 12px">' +
      '<span><b>' + esc(p.name || "(no name)") + "</b> " +
      '<span style="color:var(--muted);font-size:12px">' + esc(p.phone ? "+998 " + p.phone : "no phone") + " · No. " + esc(p.numbers.join(", ")) + "</span></span>" +
      '<span style="font-size:12px;white-space:nowrap">' + p.results.length + " taken" +
      (p.pending.length ? " · " + p.pending.length + " in progress" : "") + " · " + p.testsLeft + " new left" + esc(overall) + "</span></button>";
    if (open) {
      html += '<div style="padding:0 12px 12px">';
      if (p.pending.length) {
        html += '<div style="font-size:12px;margin:4px 0 8px">Handed out, no result yet: ' +
          p.pending.map(function (a) { return esc(a.test) + " (No. " + esc(a.candidateNumber) + ", " + esc(new Date(a.assignedAt).toLocaleDateString()) + ")"; }).join("; ") + "</div>";
      }
      html += p.results.length ? historyTableHTML(p.results, true) : '<div style="color:var(--muted);font-size:13px">No results yet.</div>';
      html += "</div>";
    }
    html += "</div>";
  }
  return html + "</div>";
}
