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
var hasAnimatedCards = false; // only animate cards on first appearance
// --- Admin & deadline ---
// The admin password is checked by the Worker (ADMIN_PASSWORD_HASH secret).
// No hash ships with this file any more: it used to, so anyone could read it.
function adminAuthHash() {
  try {
    return sessionStorage.getItem("adminAuthHash") || "";
  } catch (e) {
    return "";
  }
}
var headerClickCount = 0;
var headerClickTimer = null;
var adminAuthenticated = false;
var adminStatus = "";
var deadline = null; // Date object or null
var testDate = null; // Date object for actual test day (Bot Reminders)
var cleanupDelayDays = 2; // Auto-cleanup delay in days
var adminActiveTab = "deadline"; // 'deadline' or 'sessions'
var adminSessionDraft = null; // working copy while editing sessions
var adminFailedAttempts = 0;
var adminSaveTimer = null;
var adminLockedUntil = 0;
var ADMIN_MAX_ATTEMPTS = 5;
var ADMIN_LOCKOUT_MS = 60000; // 1 minute lockout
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
  { key: "bot_text_reminder_header_template", label: "Reminder header (use {name})", rows: 4 },
  { key: "bot_text_reminder_tips", label: "Reminder tips section (use {alarm})", rows: 6 },
];

// Restore admin session from sessionStorage
try {
  if (sessionStorage.getItem("adminAuth") === "1") {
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
  if (!el) return;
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
  if (!el) return;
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

async function loadSeats() {
  // Load session config FIRST so VALID_SLOT_IDS is correct before filtering seat rows
  await loadSessionConfig();
  await loadDeadline();
  normalizeDayConfig();

  // Regular mode skips the entire Seats infrastructure — no pools, no caps.
  if (registrationMode === "regular") {
    loadError = false;
    var existingReg = getRegistration();
    if (existingReg) {
      step = 3;
    } else {
      step = 2;
    }
    render();
    return;
  }

  try {
    var res = await fetchWithRetry(API + "?sheet=Seats");
    if (!res.ok) throw new Error("Seats API error " + res.status);
    var rows = await res.json();
    if (!Array.isArray(rows))
      throw new Error("Unexpected response from Seats sheet");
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
          API + "/search?sheet=Registrations&Phone=" + encodeURIComponent(verifyPhone)
        );
        if (verifyRes.ok) {
          var verifyRows = await verifyRes.json();
          if (!Array.isArray(verifyRows) || verifyRows.length === 0) {
            // Keep local registration active so code updates never wipe student registrations!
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
            var updatedRegData = {
              name: serverReg.Name || serverReg.name || existing.name,
              phone: existing.phone,
              slotId: matchedSlot ? matchedSlot.id : existing.slotId,
              slotLabel: serverReg.Session || existing.slotLabel,
              school: serverReg.School || serverReg.school || existing.school,
              candidateNumber: serverReg.CandidateNumber || serverReg.candidatenumber || existing.candidateNumber,
            };
            var serverEt = serverReg.ExamType || serverReg.examtype;
            if (serverEt) {
              updatedRegData.examType = String(serverEt).toLowerCase() === "speaking" ? "speaking" : "main";
            } else if (existing.examType) {
              updatedRegData.examType = existing.examType;
            }
            var serverSpeak = serverReg.SpeakingTime || serverReg.speakingtime;
            if (serverSpeak) updatedRegData.speakTime = serverSpeak;
            var serverMain = serverReg.MainTime || serverReg.maintime;
            if (serverMain) updatedRegData.mainTime = serverMain;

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
  if (OPENED_ON_HISTORY || location.hash === "#/history") step = HISTORY_STEP;
  if (location.hash === "#/admin") {
    step = 99;
    adminStatus = "";
  }
  render();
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

async function updateRegistrationSlot(
  phone,
  newSlotLabel,
  newExamType,
  newSpeakTime,
  newMainTime,
) {
  var payload = { Session: sheetTime(newSlotLabel) };
  if (newExamType)
    payload.ExamType = newExamType === "speaking" ? "Speaking" : "Main";
  if (newSpeakTime !== undefined) payload.SpeakingTime = newSpeakTime || "";
  if (newMainTime !== undefined) payload.MainTime = newMainTime || "";
  var res = await fetch(
    API + "/Phone/" + phonePathSeg(phone) + "?sheet=Registrations",
    {
      method: "PATCH",
      headers: registrationAuthHeaders(),
      body: JSON.stringify({ data: payload }),
    },
  );
  if (!res.ok) throw new Error("Update API error " + res.status);
  return res;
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

function renderProgressBar(activeStep) {
  // Confirming in the Telegram bot is mandatory, so it is always the last
  // step: the bar must never look complete before that is done.
  var names;
  var current;
  if (registrationMode === "regular") {
    names = ["Your details", "Telegram"];
    current = 0;
  } else {
    // Show the speaking step whenever at least one session has speaking
    // enabled. Before the student picks a session we don't know which they'll
    // choose, so we optimistically show it if any speaking session exists.
    var anyMS = SLOTS.some(function (s) {
      return s.speakingEnabled !== false && Number(s.teachers) > 0;
    });
    var hasSpeakStep = form.slot ? isMSSession(form.slot) : anyMS;
    names = hasSpeakStep
      ? ["Session", "Speaking", "Details", "Telegram"]
      : ["Session", "Details", "Telegram"];
    current = activeStep === 1 ? 0 : activeStep === 6 ? 1 : names.length - 2;
  }
  var labels = "";
  for (var i = 0; i < names.length; i++) {
    labels +=
      "<span" + (i === current ? ' class="current"' : "") + ">" +
      (i + 1) + " \u00b7 " + names[i] +
      "</span>";
  }
  var widthPct = Math.round(((current + 1) / names.length) * 100);

  return (
    '<div class="dl-progress-wrap">' +
    '<div class="dl-progress-labels">' + labels + '</div>' +
    '<div class="dl-progress">' +
    '<div class="dl-progress-fill" style="width:' + widthPct + '%"></div>' +
    '</div>' +
    '</div>'
  );
}

// Shown just above the reserve button: this form does not finish a
// registration, so the mandatory bot step is announced before the student
// commits instead of surprising them on the next screen.
function tgNextStepNote() {
  return (
    '<div class="next-step-note">' +
    '<span class="next-step-badge" aria-hidden="true">Next step</span>' +
    '<span class="next-step-text">' +
    '<strong>One more step after this.</strong> Reserving holds your seat; it is only confirmed once you open our <strong>Telegram bot</strong> and press <strong>Start</strong>. It takes a few seconds.' +
    '</span>' +
    '</div>'
  );
}

// --- Render functions ---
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
      '<div class="cycle-panel-eyebrow">New test cycle</div>' +
      '<h2 class="cycle-panel-title">A new test has opened.</h2>' +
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
  
  var progressHtml = renderProgressBar(1);
  
  var cards = SLOTS.map(function (s) {
    var mainRem = seats[s.id] !== undefined ? Number(seats[s.id]) : getMaxSeats(s.id);
    var rem = mainRem;
    var slotMax = getMaxSeats(s.id);
    var urgentThreshold = Math.max(1, Math.ceil(slotMax * 0.2));
    var isFull = rem <= 0;
    var isSel = form.slot === s.id;
    var isUrgent = rem <= urgentThreshold && !isFull;
    var cls = ["time-card", isFull ? "full" : "", isSel ? "selected" : "", !hasAnimatedCards ? "animate-in" : "", isUrgent ? "urgent" : ""]
      .filter(Boolean)
      .join(" ");
      
    // Doors open time (15 mins before label)
    var doorsTimeStr = getDoorsOpenTime(s.label);
    
    // Session exam type badge
    var hasSpeaking = s.speakingEnabled !== false && Number(s.teachers) > 0;
    var typeBadgeClass = hasSpeaking ? "session-type-badge speaking" : "session-type-badge lr-only";
    var typeBadgeText = hasSpeaking ? "🗣️ Main + Speaking" : "🎧 Listening & Reading Only";
    var typeDescText = hasSpeaking ? "Includes 15-min Speaking Interview" : "Listening & Reading Modules (No Speaking)";

    // Badge styling and text
    var badgeClass = "time-card-badge";
    var badgeText = s.period;
    if (isFull) {
      badgeClass += " full";
      badgeText = "Full";
    } else if (isUrgent) {
      badgeClass += " urgent";
      badgeText = "Almost full";
    }
    
    var badgeHtml = badgeText ? '<span class="' + badgeClass + '">' + badgeText + '</span>' : "";
    var typeBadgeHtml = '<span class="' + typeBadgeClass + '">' + typeBadgeText + '</span>';
    
    // Count html text
    var countHtml = isFull 
      ? '<strong>0</strong> / ' + slotMax + ' seats'
      : '<strong>' + rem + '</strong> / ' + slotMax + ' seats';
      
    // Capsule segments dots (taken dots are filled/taken, avail are empty/avail)
    var dotHtml = Array.from({ length: slotMax }, function (_, i) {
      return (
        '<div class="seat-dot ' +
        (i < slotMax - rem ? "taken" : "avail") +
        '"></div>'
      );
    }).join("");
    
    var onclick = isFull ? "" : "onclick=\"selectSlot('" + s.id + "')\"";
    
    return (
      '<div class="' + cls + '" ' + onclick + '>' +
      '<span class="time-card-radio"></span>' +
      '<div class="time-card-content">' +
      '<div class="time-card-title-row" style="gap:6px;flex-wrap:wrap;align-items:center">' +
      '<div class="time-label">' + s.label + '</div>' +
      typeBadgeHtml +
      badgeHtml +
      '</div>' +
      '<div class="time-card-period">' + doorsTimeStr + ' &bull; ' + typeDescText + '</div>' +
      '</div>' +
      '<div class="time-card-meter">' +
      '<div class="time-card-count">' + countHtml + '</div>' +
      '<div class="seat-dots">' + dotHtml + '</div>' +
      '</div>' +
      '</div>'
    );
  }).join("");
  
  var canNext = form.slot && (seats[form.slot] === undefined || seats[form.slot] > 0);
  return (
    countdownHtml +
    errBanner +
    progressHtml +
    '<div class="section-label">Select test session</div>' +
    '<div class="time-grid">' +
    cards +
    "</div>" +
    '<button class="btn-primary" onclick="goNext()" ' +
    (canNext ? "" : "disabled") +
    ">" +
    "Continue" +
    '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" style="margin-left: 8px; vertical-align: middle;"><path d="M1 7h12m0 0L8 2m5 5l-5 5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
    "</button>" +
    (errors.slot
      ? '<div class="error-msg" style="text-align:center;margin-top:8px">' +
        errors.slot +
        "</div>"
      : "")
  );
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
  var grid = buildSpeakingGrid(SLOTS, dayConfig);
  var teachers = Math.max(0, Number(si.teachers) || 0);
  var mDur = Number(si.mainDuration) || MAIN_DURATION_DEFAULT;
  var mainStart = toMin(si.label);
  var mainEnd = mainStart + mDur;

  // Filter OUT unchoosable cells that overlap the candidate's main exam time
  var choosableGrid = grid.filter(function (g) {
    return g.blockedByMain.indexOf(si.id) === -1;
  });

  var cells = choosableGrid.map(function (g) {
    var rem = seats[g.poolId] !== undefined ? Number(seats[g.poolId]) : g.capacity;
    var isFull = rem <= 0;
    var isSelected = form.speak === g.label;
    var disabled = isFull || g.capacity <= 0;
    var reason = "";
    if (isFull) reason = "Full";
    else if (g.capacity <= 0) reason = "No teachers";

    var cls = ["speak-cell"];
    if (disabled) cls.push("disabled");
    if (isSelected) cls.push("selected");
    if (isFull) cls.push("full");

    var onclick = disabled ? "" : "onclick=\"selectSpeak('" + g.label + "')\"";
    var title = disabled ? ' title="' + esc(reason) + '"' : "";
    return (
      '<div class="' + cls.join(" ") + '"' + onclick + title + '>' +
      '<div class="speak-time">' + g.label + '</div>' +
      '<div class="speak-seats">' +
      (disabled
        ? esc(reason)
        : '<strong>' + rem + '</strong>/' + g.capacity + ' seat' + (g.capacity === 1 ? '' : 's')) +
      '</div>' +
      '</div>'
    );
  }).join("");

  var canNext = !!form.speak;
  var anyOpen = choosableGrid.some(function (g) {
    var rem = seats[g.poolId] !== undefined ? Number(seats[g.poolId]) : g.capacity;
    return rem > 0 && g.capacity > 0;
  });
  var progressHtml = renderProgressBar(6);
  var summary =
    '<div class="selected-slot-recap"><div>' +
    '<div style="font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin-bottom:3px">Main exam</div>' +
    '<div class="recap-time">' + esc(si.label) + ' &mdash; ends ' + toHHMM(mainEnd) + '</div></div>' +
    '<span class="recap-change" onclick="goBackToStep1()">Change</span></div>';

  var hint =
    '<div class="speak-hint">Pick a 15-min speaking slot. Greyed cells overlap your main exam, are full, or fall outside the day window. ' +
    (teachers > 0
      ? teachers + ' teacher' + (teachers === 1 ? '' : 's') + ' assess in parallel.'
      : 'Speaking is currently disabled (0 teachers).') +
    '</div>';

  return (
    progressHtml +
    summary +
    '<div class="section-label">Choose your speaking time</div>' +
    hint +
    '<div class="speak-grid">' + cells + '</div>' +
    (anyOpen
      ? ""
      : '<div class="err-banner" role="status" style="margin-top:12px">No speaking times are left for this session. Go back and choose another session, or ask the desk to add an assessor.</div>') +
    '<button class="btn-primary" onclick="goSpeakNext()" ' + (canNext ? "" : "disabled") + '>Continue</button>' +
    '<button class="btn-secondary" onclick="goBackToStep1()">Back</button>'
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
  var progressHtml = renderProgressBar(5);
  return (
    progressHtml +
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
    var progressHtml = renderProgressBar(2);
    var ajSel = form.school === "adam_johns";
    var otSel = form.school === "other";
    var recapHtml = '<div class="selected-slot-recap"><div>' +
      '<div style="font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin-bottom:3px">Arrival time</div>' +
      '<div class="recap-time">' + (arrivalDisp ? esc(arrivalDisp) : 'Not set — ask admin') + '</div></div></div>';
    var instructionsHtml = instr
      ? '<div class="sched-box"><div class="sched-title">Instructions</div><div style="font-size:13px;line-height:1.5;white-space:pre-wrap">' + esc(instr) + '</div></div>'
      : '';
    return (
      progressHtml +
      recapHtml +
      instructionsHtml +
      '<div class="section-label">Your details</div>' +
      '<div class="field-group"><label class="field-label">Full name</label>' +
      '<input id="inp-name" class="field-input ' + (errors.name ? "error error-shake" : "") + '" type="text" value="' + esc(form.name) + '" placeholder="e.g. Amir Karimov" maxlength="80" autocomplete="name" />' +
      (errors.name ? '<div class="error-msg" id="err-name">' + errors.name + "</div>" : "") +
      "</div>" +
      '<div class="field-group"><label class="field-label">Phone number</label>' +
      '<div class="phone-wrap"><div class="phone-prefix">+998</div>' +
      '<input id="inp-phone" class="field-input ' + (errors.phone ? "error error-shake" : "") + '" type="tel" value="' + esc(form.phone) + '" placeholder="90-999-99-99" maxlength="12" style="flex:1" autocomplete="tel" /></div>' +
      (errors.phone ? '<div class="error-msg" id="err-phone">' + errors.phone + "</div>" : "") +
      "</div>" +
      '<div class="field-group" style="margin-top:1.25rem"><div class="section-label">Where do you study?</div>' +
      '<div class="radio-group">' +
      '<div class="radio-card ' + (ajSel ? "selected" : "") + '" data-val="adam_johns" onclick="setSchool(\'adam_johns\')"><div class="radio-circle ' + (ajSel ? "on" : "") + '"></div><span class="radio-text">Adam &amp; John\'s</span></div>' +
      '<div class="radio-card ' + (otSel ? "selected" : "") + '" data-val="other" onclick="setSchool(\'other\')"><div class="radio-circle ' + (otSel ? "on" : "") + '"></div><span class="radio-text">Other school</span></div>' +
      "</div>" +
      (errors.school ? '<div class="error-msg" id="err-school">' + errors.school + "</div>" : "") +
      "</div>" +
      tgNextStepNote() +
      '<button class="btn-primary" onclick="submitForm()" ' + (submitting ? "disabled" : "") + ">" +
      (submitting ? "Reserving…" : "Reserve my seat") +
      "</button>"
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
  // Schedule recap for Main+Speaking mode — shows the picked main + speaking times.
  var schedPill = "";
  var schedBoxHtml = "";
  if (isMSSession(form.slot) && form.speak) {
    var mainStart = toMin(slotInfo.label);
    var mDur = Number(slotInfo.mainDuration) || MAIN_DURATION_DEFAULT;
    var spkStart = toMin(form.speak);
    var ordering = spkStart < mainStart ? "Speaking first" : "Main first";
    schedPill = '<span class="recap-pill ' + (spkStart < mainStart ? "ps" : "pm") + '">' + ordering + '</span>';
    schedBoxHtml =
      '<div class="sched-box"><div class="sched-title">Your schedule</div>' +
      '<div class="sched-row"><span class="sched-label">Main exam</span><span class="sched-val mv">' +
      slotInfo.label + ' &ndash; ' + toHHMM(mainStart + mDur) +
      "</span></div>" +
      '<div class="sched-row"><span class="sched-label">Speaking slot</span><span class="sched-val sv">' +
      form.speak + ' &ndash; ' + toHHMM(spkStart + (Number(slotInfo.speakingDuration) || SPEAK_DURATION_DEFAULT)) +
      "</span></div>" +
      '<div class="sched-note">All seats are guaranteed — no overlap with your main exam.</div>' +
      "</div>";
  }
  var progressHtml = renderProgressBar(2);
  var ajSel = form.school === "adam_johns";
  var otSel = form.school === "other";
  return (
    progressHtml +
    '<div class="selected-slot-recap"><div>' +
    '<div style="font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin-bottom:3px">Selected session</div>' +
    '<div class="recap-time">' +
    slotInfo.label +
    (slotInfo.period ? " \u2014 " + slotInfo.period : "") +
    schedPill +
    "</div></div>" +
    '<span class="recap-change" onclick="goBack()">Change</span></div>' +
    schedBoxHtml +
    '<div class="section-label">Your details</div>' +
    '<div class="field-group"><label class="field-label">Full name</label>' +
    '<input id="inp-name" class="field-input ' +
    (errors.name ? "error error-shake" : "") +
    '" type="text" value="' +
    esc(form.name) +
    '" placeholder="e.g. Amir Karimov" maxlength="80" autocomplete="name" />' +
    (errors.name
      ? '<div class="error-msg" id="err-name">' + errors.name + "</div>"
      : "") +
    "</div>" +
    '<div class="field-group"><label class="field-label">Phone number</label>' +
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
    '<div class="field-group" style="margin-top:1.25rem"><div class="section-label">Where do you study?</div>' +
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
    '<button class="btn-primary" onclick="submitForm()" ' +
    (submitting ? "disabled" : "") +
    ">" +
    (submitting ? "Reserving\u2026" : "Reserve my seat") +
    "</button>" +
    '<button class="btn-secondary" onclick="goBack()">Back</button>'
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
      if (nowConfirmed) stopTgStatusPolling();
      render();
    } catch (e) {}
  };
  tgStatusTimer = setInterval(tick, 4000);
  tick();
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
  var tgPhone = (reg.phone || '').replace(/\D/g, '');
  // The private link code proves this chat belongs to this registration; a
  // phone-number link could be opened by anyone who knows the number.
  var tgLink = reg.linkToken
    ? 'https://t.me/ajmockbot?start=' + encodeURIComponent(reg.linkToken)
    : 'https://t.me/ajmockbot?start=998' + tgPhone;
  // A registration finishes only once the bot link is made (server keeps
  // Confirmed=false until then), so the screen says so and waits for it.
  var pending = reg.confirmed !== true && reg.expired !== true;
  if (reg.expired === true) {
    stopTgStatusPolling();
    return (
      '<div class="success-screen">' +
      '<div class="success-icon" style="background:#fef3c7;color:#92400e">!</div>' +
      '<div class="manage-title">Your hold expired</div>' +
      '<div class="manage-sub">Registration finishes only through the Telegram bot. The 45-minute hold for ' +
      esc(reg.candidateNumber || '') +
      ' was released, so your seat is no longer reserved. Register again to pick a seat and confirm in the bot.</div>' +
      '<button class="btn btn-primary" type="button" onclick="startOverFromExpired()">Register again</button>' +
      '</div>'
    );
  }
  if (pending) startTgStatusPolling(reg);
  else stopTgStatusPolling();
  return (
    '<div class="success-screen">' +
    (pending
      ? ""
      : '<div class="confetti-wrap"><div class="confetti-dot"></div><div class="confetti-dot"></div><div class="confetti-dot"></div><div class="confetti-dot"></div><div class="confetti-dot"></div><div class="confetti-dot"></div><div class="confetti-dot"></div><div class="confetti-dot"></div></div>') +
    // A pending registration is not a success yet: show the pending clock,
    // never the green tick, so the screen cannot read as "done".
    '<div class="success-icon' + (pending ? ' is-pending"' : '"') + '>' +
    (pending
      ? '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7.5 12 12 15.5 14"/></svg>'
      : '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>') +
    '</div>' +
    '<div class="manage-title">' + (pending ? 'Confirm your seat in Telegram' : 'You&#39;re registered!') + '</div>' +
    '<div class="manage-sub">' + (pending
      ? 'Registration is not finished yet. Your seat is held for 45 minutes and only becomes yours once you press <strong>Start</strong> in our Telegram bot.'
      : 'Your spot is confirmed. Arrive 10 minutes early with your student ID.') + '</div>' +
    (pending
      ? '<div class="tg-required" role="region" aria-label="Required: confirm in Telegram">' +
        '<div class="tg-required-head">' +
        '<span class="tg-required-badge">Required &middot; final step</span>' +
        '<span class="tg-required-title">Finish in the Telegram bot</span>' +
        '</div>' +
        '<ol class="tg-required-steps">' +
        '<li><span class="tg-step-num" aria-hidden="true">1</span><span>Tap <strong>Open Telegram bot</strong> below.</span></li>' +
        '<li><span class="tg-step-num" aria-hidden="true">2</span><span>Press <strong>Start</strong> in the chat so we can match your phone number.</span></li>' +
        '<li><span class="tg-step-num" aria-hidden="true">3</span><span>Come back to this page &mdash; it confirms by itself.</span></li>' +
        '</ol>' +
        '<a class="tg-required-btn" href="' +
        tgLink +
        '" target="_blank" rel="noopener"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>Open Telegram bot</a>' +
        '<div class="tg-pending" role="status"><span class="tg-pending-dot" aria-hidden="true"></span>Waiting for confirmation&hellip; the page updates by itself</div>' +
        '</div>'
      : '') +
    '<div class="booking-card">' +
    (pending
      ? '<div class="booking-status"><span class="booking-status-pill">Not confirmed yet</span><span class="booking-status-note">The seat we are holding for you</span></div>'
      : '') +
    '<div class="booking-row"><span class="booking-row-label">Candidate No.</span><span class="booking-row-val" style="font-weight:700;color:var(--primary)">' +
    esc(reg.candidateNumber || reg.CandidateNumber || reg.candidatenumber || 'N/A') +
    '</span></div>' +
    '<div class="booking-row"><span class="booking-row-label">Name</span><span class="booking-row-val">' +
    esc(reg.name) +
    "</span></div>" +
    '<div class="booking-row"><span class="booking-row-label">Session</span><span class="booking-row-val">' +
    esc(slotLabel) +
    "</span></div>" +
    (reg.examType
      ? '<div class="booking-row"><span class="booking-row-label">Exam type</span><span class="booking-row-val" style="color:' +
        (reg.examType === "speaking" ? "var(--speak)" : "var(--main)") +
        '">' +
        (reg.examType === "speaking" ? "Speaking First" : "Main") +
        "</span></div>"
      : "") +
    (reg.speakTime
      ? '<div class="booking-row"><span class="booking-row-label">Speaking time</span><span class="booking-row-val" style="color:var(--speak)">' +
        esc(speakTime) +
        ' <span style="font-weight:400;font-size:12px;color:var(--muted)">(est.)</span></span></div>'
      : "") +
    (reg.mainTime
      ? '<div class="booking-row"><span class="booking-row-label">' +
        (reg.examType === "speaking" ? "Main exam" : "Main exam") +
        ' time</span><span class="booking-row-val" style="color:var(--main)">' +
        esc(mainTime) +
        ' <span style="font-weight:400;font-size:12px;color:var(--muted)">(est.)</span></span></div>'
      : "") +
    '<div class="booking-row"><span class="booking-row-label">Phone</span><span class="booking-row-val">+998 ' +
    esc(reg.phone) +
    "</span></div>" +
    '<div class="booking-row"><span class="booking-row-label">School</span><span class="booking-row-val">' +
    esc(reg.school) +
    "</span></div>" +
    // Instructions row appears for Regular registrations (mode-agnostic check)
    (reg.regular && (reg.instructions || regularConfig.instructions)
      ? '<div class="booking-row" style="flex-direction:column;align-items:flex-start;gap:6px">' +
        '<span class="booking-row-label">Instructions</span>' +
        '<span class="booking-row-val" style="white-space:pre-wrap;font-weight:400;text-align:left">' +
        esc(reg.instructions || regularConfig.instructions) +
        '</span></div>'
      : "") +
    "</div>" +
    (pending
      ? ""
      : '<div class="tg-card">' +
        '<div class="tg-card-icon" aria-hidden="true">&#128172;</div>' +
        '<div class="tg-card-copy">' +
        '<div class="tg-card-title">Get Telegram reminders</div>' +
        '<div class="tg-card-sub">We&#39;ll message you the evening before your test</div>' +
        '</div>' +
        '<a class="tg-card-link" href="' + tgLink + '" target="_blank" rel="noopener">Open bot</a>' +
        '</div>') +
    '<div class="manage-divider" aria-hidden="true"></div>' +
    (reg.regular || !reg.speakTime
      ? ""
      : isRegistrationClosed()
        ? ""
        : '<button class="btn-primary" onclick="goChangeSpeakSlot()" style="margin-bottom:8px" ' +
          (submitting ? "disabled" : "") +
          ">Change my speaking time</button>") +
    (reg.regular
      ? "" // Regular mode has no session-picking → no Change button
      : isRegistrationClosed()
        ? '<div class="deadline-warning">' +
          '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>' +
          '<span>Registration deadline has passed &mdash; session changes are no longer available.</span>' +
          '</div>' +
          '<button class="btn-green" disabled style="opacity:0.45;cursor:not-allowed">Change my session</button>' +
          ''
        : '<button class="btn-green" onclick="goChangeSlot()" ' +
          (submitting ? "disabled" : "") +
          ">Change my session</button>") +
    "" +
    (isRegistrationClosed()
      ? '<button class="btn-danger" disabled style="opacity:0.45;cursor:not-allowed">Cancel my registration</button>'
      : '<button class="btn-danger" onclick="cancelRegistration()" ' +
        (submitting ? "disabled" : "") +
        ">Cancel my registration</button>") +
    "</div>"
  );
}

var newSpeakChoice = null;
var changeSpeakError = null;

function goChangeSpeakSlot() {
  newSpeakChoice = null;
  changeSpeakError = null;
  step = 7;
  render();
}

function selectNewSpeak(label) {
  newSpeakChoice = newSpeakChoice === label ? null : label;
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
    return s.id === reg.slotId || s.label === reg.slotLabel;
  });
  if (!si) {
    step = 3;
    return renderManage();
  }

  var grid = buildSpeakingGrid(SLOTS, dayConfig);
  var choosableGrid = grid.filter(function (g) {
    return g.blockedByMain.indexOf(si.id) === -1;
  });

  var currentSpeak = String(reg.speakTime || "").replace(/ \(est\.\)$/, "").trim();

  var cells = choosableGrid.map(function (g) {
    var rem = seats[g.poolId] !== undefined ? Number(seats[g.poolId]) : g.capacity;
    var isMine = g.label === currentSpeak;
    var isFull = rem <= 0 && !isMine;
    var isSelected = newSpeakChoice === g.label;
    var disabled = isFull || g.capacity <= 0 || isMine;

    var reason = "";
    if (isMine) reason = "Current slot";
    else if (isFull) reason = "Full";
    else if (g.capacity <= 0) reason = "No teachers";

    var cls = ["speak-cell"];
    if (disabled) cls.push("disabled");
    if (isSelected) cls.push("selected");
    if (isMine) cls.push("mine");
    if (isFull) cls.push("full");

    var onclick = disabled ? "" : "onclick=\"selectNewSpeak('" + g.label + "')\"";
    var title = disabled ? ' title="' + esc(reason) + '"' : "";

    return (
      '<div class="' + cls.join(" ") + '"' + onclick + title + '>' +
      '<div class="speak-time">' + g.label + '</div>' +
      '<div class="speak-seats">' +
      (isMine
        ? '<strong style="color:var(--green)">Your slot</strong>'
        : disabled
          ? esc(reason)
          : '<strong>' + rem + '</strong>/' + g.capacity + ' seat' + (g.capacity === 1 ? '' : 's')) +
      '</div>' +
      '</div>'
    );
  }).join("");

  var canConfirm = !!newSpeakChoice && newSpeakChoice !== currentSpeak;
  var errCard = changeSpeakError
    ? '<div class="err-banner" style="margin-bottom:14px"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg><span>' + esc(changeSpeakError) + '</span></div>'
    : "";

  return (
    '<div class="section-label">Change Speaking Time</div>' +
    errCard +
    '<div class="selected-slot-recap" style="margin-bottom:16px"><div>' +
    '<div style="font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin-bottom:3px">Current registration</div>' +
    '<div class="recap-time">Candidate #' + esc(reg.candidateNumber || reg.CandidateNumber) + ' &bull; ' + esc(reg.slotLabel) + ' &bull; Current Speaking: ' + esc(currentSpeak) + '</div></div></div>' +
    '<div class="speak-hint">Select a new 15-minute speaking slot for your test day.</div>' +
    '<div class="speak-grid" style="margin-bottom:20px">' + cells + '</div>' +
    '<button class="btn-primary" onclick="confirmChangeSpeakSlot()" ' + (canConfirm && !submitting ? "" : "disabled") + '>' +
    (submitting ? "Updating speaking time…" : "Confirm new speaking time") +
    '</button>' +
    '<button class="btn-secondary" onclick="step=3;render()">Cancel</button>'
  );
}

async function confirmChangeSpeakSlot() {
  if (!newSpeakChoice || submitting) return;
  var reg = getRegistration();
  if (!reg) return;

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
    var rem = seats[s.id] !== undefined ? Number(seats[s.id]) : getMaxSeats(s.id);
    var slotMax = getMaxSeats(s.id);
    var urgentThreshold = Math.max(1, Math.ceil(slotMax * 0.2));
    var isMine = s.id === reg.slotId;
    var isFull = rem === 0 && !isMine;
    var isSel = newSlotChoice === s.id;
    var isUrgent = rem <= urgentThreshold && !isFull && !isMine;
    var cls = [
      "time-card",
      isFull ? "full" : "",
      isSel ? "selected" : "",
      isMine ? "mine" : "",
      isUrgent ? "urgent" : "",
    ]
      .filter(Boolean)
      .join(" ");

    // Doors open time (15 mins before label)
    var doorsTimeStr = getDoorsOpenTime(s.label);

    // Badge styling and text
    var badgeClass = "time-card-badge";
    var badgeText = s.period;
    if (isMine) {
      badgeClass += " mine";
      badgeText = "Your current slot";
    } else if (isFull) {
      badgeClass += " full";
      badgeText = "Full";
    } else if (isUrgent) {
      badgeClass += " urgent";
      badgeText = "Almost full";
    }
    
    var badgeHtml = badgeText ? '<span class="' + badgeClass + '">' + badgeText + '</span>' : "";

    // Count html text
    var countHtml = isMine
      ? '<strong>' + rem + '</strong> / ' + slotMax + ' seats'
      : isFull
        ? '<strong>0</strong> / ' + slotMax + ' seats'
        : '<strong>' + rem + '</strong> / ' + slotMax + ' seats';

    // Capsule segments dots (taken dots are filled/taken, avail are empty/avail)
    var dotHtml = Array.from({ length: slotMax }, function (_, i) {
      return (
        '<div class="seat-dot ' +
        (i < slotMax - rem ? "taken" : "avail") +
        '"></div>'
      );
    }).join("");

    var onclick =
      isFull || isMine ? "" : "onclick=\"selectNewSlot('" + s.id + "')\"";

    return (
      '<div class="' + cls + '" ' + onclick + '>' +
      '<span class="time-card-radio"></span>' +
      '<div class="time-card-content">' +
      '<div class="time-card-title-row">' +
      '<div class="time-label">' + s.label + '</div>' +
      badgeHtml +
      '</div>' +
      '<div class="time-card-period">' + doorsTimeStr + '</div>' +
      '</div>' +
      '<div class="time-card-meter">' +
      '<div class="time-card-count">' + countHtml + '</div>' +
      '<div class="seat-dots">' + dotHtml + '</div>' +
      '</div>' +
      '</div>'
    );
  }).join("");
  var canConfirm =
    newSlotChoice && newSlotChoice !== reg.slotId &&
    (seats[newSlotChoice] === undefined || seats[newSlotChoice] > 0);
  return (
    errBanner +
    '<div class="change-slot-title">Change your session</div>' +
    '<div class="change-slot-sub">Your current slot is highlighted in green. Pick a new one below.</div>' +
    '<div class="section-label">Available sessions</div>' +
    '<div class="time-grid">' +
    cards +
    "</div>" +
    '<button class="btn-green" onclick="confirmChangeSlot()" ' +
    (canConfirm && !submitting ? "" : "disabled") +
    ">" +
    (submitting ? "Saving\u2026" : "Confirm new session") +
    "</button>" +
    '<button class="btn-secondary" onclick="step=3;newSlotChoice=null;render()">Cancel</button>'
  );
}

function render() {
  var targetHash = step === 99 ? "#/admin" : step === HISTORY_STEP ? "#/history" : "#step" + step;
  if (step !== 3) stopTgStatusPolling();
  // Push state to history so mobile back button works properly
  if (!history.state || history.state.step !== step) {
    history.pushState({ step: step }, "", targetHash);
  } else if (location.hash !== targetHash) {
    history.replaceState({ step: step }, "", targetHash);
  }

  var appEl = document.getElementById("app");
  if (appEl) {
    if (step === 99) {
      appEl.classList.add("admin-mode");
    } else {
      appEl.classList.remove("admin-mode");
    }
  }

  // Subtitle adapts to mode — Regular has no session-picker.
  var subEl = document.getElementById("header-subtitle");
  if (subEl) {
    subEl.textContent = registrationMode === "regular"
      ? "Enter your details below and we will confirm your seat by phone."
      : "Pick a session, choose your speaking time, and confirm your details. It takes about two minutes.";
  }

  var el = document.getElementById("main");
  var eyebrowEl = document.querySelector(".header-eyebrow");
  if (eyebrowEl) {
    eyebrowEl.textContent = step === 99 ? "Operations" : "Candidate registration";
  }
  var html = "";
  if (step === 1) {
    html = renderStep1();
    if (!hasAnimatedCards) {
      hasAnimatedCards = true;
    }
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

  // Wrap in step-view-container for premium view transitions!
  var stepChanged = (prevStep !== step);
  prevStep = step;
  var containerClass = "step-view-container" + (stepChanged ? " animate-step" : "");
  el.innerHTML = '<div class="' + containerClass + '">' + html + '</div>';
  makeCardsAccessible();

  if (step === 2) {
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
  if (step === 99) {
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
        "Seat held, <strong>not confirmed</strong> — finish in the Telegram bot" +
        ' · <a href="#step3" onclick="return goManage(event)">Open</a>';
    } else {
      text =
        "Seat reserved for <strong>" + esc(formatTestDate(testDate)) + "</strong>" +
        (reg.slotLabel ? " · " + esc(plainTime(reg.slotLabel)) : "") +
        ' · <a href="#step3" onclick="return goManage(event)">Manage booking</a>';
    }
  } else if (isRegistrationClosed()) {
    cls += " cs-off";
    text = "Registration is closed for the current test. Keep this page for the next cycle.";
  } else {
    var closeIn = deadline ? deadline.getTime() - Date.now() : null;
    text = deadline
      ? "Registration open · closes <strong>" + esc(formatDeadline(deadline)) + "</strong>"
      : "Registration open · test date <strong>" + esc(formatTestDate(testDate)) + "</strong>";
    if (closeIn !== null && closeIn > 0 && closeIn < 48 * 60 * 60 * 1000) {
      cls += " cs-warn";
    }
    if (reg === null && step !== 10) {
      text += " · takes about two minutes";
    }
  }
  el.className = cls;
  el.innerHTML =
    '<span class="cs-dot" aria-hidden="true"></span>' +
    '<span class="cs-label">Test cycle</span>' +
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
  }, 3000);
}

// --- Escape key handler ---
document.addEventListener("keydown", function (e) {
  if (e.key === "Escape" && step === 99) {
    step = 1;
    render();
  }
});

// --- Actions ---
function selectSlot(id) {
  if (VALID_SLOT_IDS.indexOf(id) === -1) return;
  form.slot = form.slot === id ? null : id;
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
  form.speak = form.speak === label ? null : label;
  render();
}

function goSpeakNext() {
  if (!form.speak || !form.slot) return;
  // Server is authoritative — but check the pool client-side for fast feedback.
  var pid = speakPoolId(form.speak);
  var rem = seats[pid] !== undefined ? Number(seats[pid]) : null;
  if (rem !== null && rem <= 0) {
    alert("Sorry, that speaking slot just filled up. Please choose another.");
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
    alert("Sorry, that pool just filled up. Please choose again.");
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
    alert("Registration is closed — you can no longer change your exam type.");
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
    alert("Exam type switching is not available for this session.");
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
  if (existingReg) {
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
    return;
  }
  if (isRegistrationClosed()) {
    alert("Registration is now closed.");
    render();
    return;
  }
  if (getRegistration()) {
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
      };
      saveRegistration(rReg);
      renewalAttempted = false;
      submitting = false;
      step = 3;
      render();
    } catch (err) {
      submitting = false;
      var rb = document.querySelector(".btn-primary");
      if (rb) { rb.disabled = false; rb.innerHTML = "Reserve my seat"; }
      if (err.message === "DUPLICATE_PHONE") {
        if (await tryAutoRenewal()) return;
        errors.phone = "";
        render();
        offerRenewal();
      } else {
        alert("Submission failed: " + err.message);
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
    alert("Sorry, this session just filled up. Please choose another time.");
    step = 1;
    render();
    return;
  }
  if (spkPool && seats[spkPool] !== undefined && seats[spkPool] <= 0) {
    alert("Sorry, that speaking slot just filled up. Please choose another.");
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
    };
    if (examTypeStr) regData.examType = examTypeStr.toLowerCase();
    if (isMS) {
      regData.speakTime = form.speak;
      regData.mainTime = slotInfo.label;
    }
    saveRegistration(regData);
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

    if (err.message === "DUPLICATE_PHONE") {
      if (await tryAutoRenewal()) return;
      errors.phone = "";
      render();
      offerRenewal();
    } else if (err.message === "SESSION_FULL") {
      alert("Sorry, this main session just filled up. Please choose another session.");
      await loadSessionConfig();
      step = 1;
      render();
    } else if (err.message === "SPEAKING_SLOT_FULL") {
      alert("Sorry, that speaking slot just filled up. Please choose another speaking slot.");
      await loadSessionConfig();
      form.speak = null;
      step = 6;
      render();
    } else {
      var banner = document.createElement("div");
      banner.className = "err-banner";
      banner.style.marginTop = "1rem";
      banner.textContent = "Submission failed: " + err.message;
      var existing = document.querySelector(".err-banner");
      if (existing) existing.remove();
      var pb = document.querySelector(".btn-primary");
      if (pb) pb.parentNode.insertBefore(banner, pb);
    }
  }
}

async function performCancellationLogic(reg) {
  if (!reg) return;
  // Always free main seat (if the session still exists).
  if (VALID_SLOT_IDS.indexOf(reg.slotId) !== -1) {
    try {
      await restoreOldSeat(reg.slotId);
    } catch (e) {
      console.warn("Could not restore main seat on cancellation (non-fatal):", e);
    }
  }
  // Free the speaking-grid pool for the chosen 15-min slot.
  var speakLabel = reg.speakTime || reg.SpeakingTime || reg.speakingtime;
  if (speakLabel) {
    speakLabel = String(speakLabel).replace(/ \(est\.\)$/, "").trim();
    if (/^\d{1,2}:\d{2}$/.test(speakLabel)) {
      try {
        await restoreOldSeat(speakPoolId(speakLabel));
      } catch (e) {
        console.warn("Could not restore speaking seat on cancellation (non-fatal):", e);
      }
    }
  }
  var cancelledSlotId = reg.slotId;

  var cleanPhone = (reg.phone || "").replace(/\D/g, "");
  if (cleanPhone.startsWith("998")) {
    cleanPhone = cleanPhone.substring(3);
  }
  var cancelPhone = "998" + cleanPhone;

  if (cleanPhone.length > 3) {
    try {
      // ?confirm=1 makes the worker AWAIT the Google Sheets sync and report
      // whether it succeeded — so the admin sees a real "synced to Sheets"
      // confirmation (or a red banner with the underlying error) instead of
      // a silent drift.
      var delRes = await fetch(
        API + "/Phone/" + phonePathSeg(cancelPhone) + "?sheet=Registrations&confirm=1",
        {
          method: "DELETE",
          headers: {
            "Content-Type": "application/json",
            "X-Admin-Hash": adminAuthHash(),
          },
        },
      );
      try {
        var delBody = await delRes.json();
        if (delBody && delBody.sheetsSync === "failed") {
          showToast("Sheets sync failed: " + (delBody.sheetsError || "see Cloudflare logs"), "error");
        }
      } catch (e) { /* response wasn't JSON — already handled */ }
    } catch (e) {
      /* deletion failure is non-fatal — seat is already restored */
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
    await performCancellationLogic(reg);
    clearRegistration();
    clearDraft();
    form = { slot: null, speak: null, name: "", phone: "", school: "" };
    examType = null;
    // Regular mode has no step 1 — bounce to the details form so the student
    // can register again immediately if they want.
    step = registrationMode === "regular" ? 2 : 1;
    render();
  } catch (err) {
    if (cancelBtn) {
      cancelBtn.disabled = false;
      cancelBtn.textContent = "Cancel my registration";
    }
    alert(
      "Could not release your seat — please check your connection and try again.",
    );
  }
}

async function confirmChangeSlot() {
  var reg = getRegistration();
  if (!reg || !newSlotChoice || newSlotChoice === reg.slotId) return;
  if (VALID_SLOT_IDS.indexOf(newSlotChoice) === -1) return;
  // Main pool capacity check (new model: main pool only at this stage).
  var newMainPool = newSlotChoice;
  if (seats[newMainPool] !== undefined && seats[newMainPool] <= 0) {
    alert("Sorry, that session just filled up. Please choose another.");
    render();
    return;
  }
  submitting = true;
  render();
  var oldSlotId = reg.slotId;
  var newSlotInfo = SLOTS.find(function (s) {
    return s.id === newSlotChoice;
  });
  if (!newSlotInfo) {
    submitting = false;
    render();
    return;
  }
  var cleanPhone = reg.phone.replace(/\D/g, "");
  var newSeatClaimed = false;
  // Free the old speaking pool so the student can pick a fresh one for the new session.
  var oldSpeakLabel = reg.speakTime || "";
  oldSpeakLabel = String(oldSpeakLabel).replace(/ \(est\.\)$/, "").trim();
  try {
    await updateSeat(newMainPool, -1);
    newSeatClaimed = true;
    if (/^\d{1,2}:\d{2}$/.test(oldSpeakLabel)) {
      try { await restoreOldSeat(speakPoolId(oldSpeakLabel)); } catch (e) {}
    }
    try {
      if (VALID_SLOT_IDS.indexOf(oldSlotId) !== -1) {
        await restoreOldSeat(oldSlotId);
      }
    } catch (e) {}
    // Clear speaking choice — the user must re-pick one valid for the new main.
    delete reg.speakTime;
    delete reg.mainTime;
    delete reg.examType;
    reg.slotId = newSlotChoice;
    reg.slotLabel = newSlotInfo.label;
    saveRegistration(reg);
    // Update sheet: clear SpeakingTime/MainTime/ExamType pending re-pick.
    try {
      await updateRegistrationSlot(
        "998" + cleanPhone,
        newSlotInfo.label,
        null,
        "",
        sheetTime(newSlotInfo.label),
      );
    } catch (e) {}
    submitting = false;
    var goSpeak = isMSSession(reg.slotId);
    newSlotChoice = null;
    if (goSpeak) {
      form.slot = reg.slotId;
      form.speak = null;
      step = 6;
    } else {
      step = 3;
    }
    render();
  } catch (err) {
    submitting = false;
    if (newSeatClaimed) {
      // New seat was claimed but something else failed — still save locally
      reg.slotId = newSlotChoice;
      reg.slotLabel = newSlotInfo.label;
      saveRegistration(reg);
      newSlotChoice = null;
      step = 3;
    } else {
      step = 3; // stay on manage screen
    }
    render();
    if (!newSeatClaimed) {
      alert(
        "Could not change session — please check your connection and try again.",
      );
    }
  }
}

// --- SHA-256 (native Web Crypto) ---
async function sha256(message) {
  if (!window.crypto || !window.crypto.subtle) {
    // crypto.subtle only available on HTTPS. Show clear error instead of silent fail.
    throw new Error(
      "Secure context required. Please access this page over HTTPS.",
    );
  }
  var msgBuffer = new TextEncoder().encode(message);
  var hashBuffer = await window.crypto.subtle.digest("SHA-256", msgBuffer);
  var hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray
    .map(function (b) {
      return b.toString(16).padStart(2, "0");
    })
    .join("");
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
    headers: { "Content-Type": "application/json", "X-Admin-Hash": adminAuthHash() },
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

async function saveDayConfig(dc) {
  var val = JSON.stringify({
    dayStart: dc.dayStart,
    dayClose: dc.dayClose,
    dayCloseOverride: !!dc.dayCloseOverride,
  });
  var res = await fetch(API + "/Key/session_day_config?sheet=Settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "X-Admin-Hash": adminAuthHash() },
    body: JSON.stringify({ data: { Value: val } }),
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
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

async function saveSessionConfig(sessions) {
  var val = JSON.stringify(sessions);
  var res = await fetch(API + "/Key/session_config?sheet=Settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "X-Admin-Hash": adminAuthHash() },
    body: JSON.stringify({ data: { Value: val } }),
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

async function saveModeConfig(mode) {
  var res = await fetch(API + "/Key/registration_mode?sheet=Settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "X-Admin-Hash": adminAuthHash() },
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
      headers: { "X-Admin-Hash": adminAuthHash() },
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
      "Content-Type": "application/json",
      "X-Admin-Hash": adminAuthHash(),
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
    headers: { "Content-Type": "application/json", "X-Admin-Hash": adminAuthHash() },
    body: JSON.stringify({ data: { Value: isoString } }),
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
}

async function saveTestDate(isoString) {
  var res = await fetch(API + "/Key/test_date?sheet=Settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "X-Admin-Hash": adminAuthHash() },
    body: JSON.stringify({ data: { Value: isoString } }),
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
}

async function saveCleanupDelayDays(val) {
  var res = await fetch(API + "/Key/cleanup_delay_days?sheet=Settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "X-Admin-Hash": adminAuthHash() },
    body: JSON.stringify({ data: { Value: String(val) } }),
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
}

async function clearDeadline() {
  var res = await fetch(API + "/Key/deadline?sheet=Settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "X-Admin-Hash": adminAuthHash() },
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
}
function routeFromHash() {
  var hash = location.hash || "";
  if (hash === "#/history") {
    if (step !== HISTORY_STEP) { step = HISTORY_STEP; render(); }
    return;
  }
  if (hash === "#/admin") {
    if (step !== 99) {
      step = 99;
      adminStatus = "";
      render();
    }
    return;
  }
  var m = /^#step(\d+)$/.exec(hash);
  if (!m) return;
  var n = parseInt(m[1], 10);
  if (n === 99) {
    if (!adminAuthenticated) {
      step = homeStep();
      render();
    }
    return;
  }
  if (n !== step) {
    step = n;
    render();
  }
}
try {
  window.addEventListener("hashchange", routeFromHash);
  window.addEventListener("popstate", routeFromHash);
} catch (e) {}

// --- Admin console chrome ---
var ADMIN_TABS = [
  ["deadline", "Deadline"],
  ["sessions", "Sessions"],
  ["mode", "Mode"],
  ["students", "Students"],
  ["results", "Results"],
  ["candidates", "Candidates"],
  ["bot", "Bot"],
];
function renderAdminChrome(panelHtml) {
  var remaining = 0;
  var configured = 0;
  for (var i = 0; i < SLOTS.length; i++) {
    var sid = SLOTS[i].id;
    if (seats[sid] !== undefined) {
      remaining += Number(seats[sid]) || 0;
      configured++;
    }
  }
  var totalReg = adminStudents ? adminStudents.length : null;
  var nav = '<nav class="admin-nav" aria-label="Admin sections">';
  for (var t = 0; t < ADMIN_TABS.length; t++) {
    var key = ADMIN_TABS[t][0];
    var isCurrent = adminActiveTab === key;
    nav +=
      '<button type="button" onclick="adminSwitchTab(\'' + key + '\')"' +
      (isCurrent ? ' aria-current="page"' : "") +
      ' aria-label="' + ADMIN_TABS[t][1] + '"' +
      ">" + ADMIN_TABS[t][1] +
      (key === "students" && totalReg !== null
        ? ' <span class="admin-tab-badge" aria-hidden="true">' + totalReg + "</span>"
        : "") +
      "</button>";
  }
  nav += "</nav>";

  return (
    '<div class="admin-page">' +
      '<div class="admin-head">' +
        '<div>' +
          '<div class="admin-eyebrow">Operations</div>' +
          '<h1 class="admin-page-title">Admin console</h1>' +
          '<div class="admin-page-sub">Deadline, sessions, roster, results and the reminder bot in one place.</div>' +
        "</div>" +
        '<div class="admin-head-actions">' +
          '<button type="button" class="btn-secondary" onclick="closeAdmin()">Back to registration</button>' +
          '<button type="button" class="btn-danger" onclick="adminLogout()">Log out</button>' +
        "</div>" +
      "</div>" +
      '<div class="admin-stats">' +
        '<div class="admin-stat"><div class="admin-stat-label">Registrations</div><div class="admin-stat-value">' +
          (totalReg !== null ? totalReg : "—") + "</div></div>" +
        '<div class="admin-stat"><div class="admin-stat-label">Seats left</div><div class="admin-stat-value">' +
          (configured ? remaining : "—") + "</div></div>" +
        '<div class="admin-stat"><div class="admin-stat-label">Registration closes</div><div class="admin-stat-value small">' +
          esc(formatDeadline(deadline)) + "</div></div>" +
        '<div class="admin-stat"><div class="admin-stat-label">Test date</div><div class="admin-stat-value small">' +
          esc(formatTestDate(testDate)) + "</div></div>" +
      "</div>" +
      '<div class="admin-body">' + nav +
        '<div class="admin-content">' + panelHtml + "</div>" +
      "</div>" +
    "</div>"
  );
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
  // Brute-force lockout check
  if (Date.now() < adminLockedUntil) {
    var secsLeft = Math.ceil((adminLockedUntil - Date.now()) / 1000);
    var statusEl0 = document.getElementById("admin-status");
    if (statusEl0) {
      statusEl0.textContent =
        "Too many attempts. Try again in " + secsLeft + "s.";
      statusEl0.className = "admin-status err";
    }
    return;
  }
  var hash;
  try {
    hash = await sha256(val);
  } catch (e) {
    var statusEl = document.getElementById("admin-status");
    if (statusEl) {
      statusEl.textContent = e.message;
      statusEl.className = "admin-status err";
    }
    return;
  }
  // Ask the Worker whether this password is right (it holds the only copy).
  var verified = false;
  try {
    var check = await fetch(API + "/admin/bot-stats", { headers: { "X-Admin-Hash": hash } });
    verified = check.ok;
  } catch (e) {
    var statusElNet = document.getElementById("admin-status");
    if (statusElNet) {
      statusElNet.textContent = "Could not reach the server. Check the connection and try again.";
      statusElNet.className = "admin-status err";
    }
    return;
  }
  if (verified) {
    adminAuthenticated = true;
    adminFailedAttempts = 0;
    adminLockedUntil = 0;
    adminStatus = "";
    try {
      sessionStorage.setItem("adminAuth", "1");
      sessionStorage.setItem("adminAuthHash", hash);
    } catch (e) {}
    render();
  } else {
    adminFailedAttempts++;
    if (adminFailedAttempts >= ADMIN_MAX_ATTEMPTS) {
      adminLockedUntil = Date.now() + ADMIN_LOCKOUT_MS;
      adminFailedAttempts = 0;
      adminStatus = "Too many failed attempts. Locked for 60 seconds.";
    } else {
      adminStatus =
        "Incorrect password. (" +
        adminFailedAttempts +
        "/" +
        ADMIN_MAX_ATTEMPTS +
        " attempts)";
    }
    var statusEl2 = document.getElementById("admin-status");
    if (statusEl2) {
      statusEl2.textContent = adminStatus;
      statusEl2.className = "admin-status err";
    }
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

function adminLogout() {
  adminAuthenticated = false;
  try {
    sessionStorage.removeItem("adminAuth");
    sessionStorage.removeItem("adminAuthHash");
  } catch (e) {}
  adminStatus = "";
  adminSessionDraft = null;
  step = homeStep();
  render();
  showToast("Logged out of admin", "info");
}

function renderAdminLoginHTML() {
  return (
    '<div class="admin-panel">' +
    '<div class="admin-eyebrow">Operations</div>' +
    '<div class="admin-title">Admin console</div>' +
    '<div class="admin-sub">Sign in to manage the deadline, sessions, roster and reminder bot.</div>' +
    '<input id="admin-pw-input" class="admin-input" type="password" placeholder="Password" aria-label="Admin password" autocomplete="current-password" />' +
    '<button class="btn-primary" style="margin-top:0" onclick="adminLogin()">Unlock</button>' +
    '<div id="admin-status" class="admin-status err" role="alert">' +
    (adminStatus || "") +
    "</div>" +
    '<button class="btn-secondary" onclick="closeAdmin()">Cancel</button>' +
    '<button class="btn-secondary" style="margin-top:4px;color:var(--red);border-color:var(--red-border)" onclick="adminLogout()">Log out</button>' +
    "</div>"
  );
}

var adminStudents = null;
var adminStudentsLoading = false;
var adminStudentsError = "";

async function adminLoadStudents(force) {
  // Smart refresh: skip if data is fresh (<30s) unless forced
  if (!force && adminStudents !== null && (Date.now() - adminStudentsLoadedAt) < 30000) {
    return;
  }
  adminStudentsLoading = true;
  adminStudentsError = "";
  render();
  try {
    var res = await fetch(API + "?sheet=Registrations", {
      headers: { "X-Admin-Hash": adminAuthHash() },
    });
    if (!res.ok) throw new Error("Failed to load " + res.status);
    var data = await res.json();
    adminStudents = Array.isArray(data) ? data.slice().reverse() : []; // show newest first
    adminStudentsLoadedAt = Date.now();
  } catch (e) {
    adminStudentsError = e.message;
  }
  adminStudentsLoading = false;
  render();
}

async function adminCancelStudent(ph, sid, et, spk) {
  if (
    !confirm(
      "Cancel this student? This will instantly free up their main and speaking seats.",
    )
  )
    return;
  // performCancellationLogic reads `reg.speakTime` to release the speak_HHMM pool.
  // Without this, the speaking slot stays decremented forever — seat leak.
  var obj = { phone: ph, slotId: sid, examType: et, speakTime: spk || "" };
  adminStudentsLoading = true;
  render();
  try {
    await performCancellationLogic(obj);
    showToast("Student cancelled successfully", "success");
    await adminLoadStudents(true); // refresh roster instantly
  } catch (e) {
    adminStudentsError = "Cancellation failed: " + e.message;
    adminStudentsLoading = false;
    render();
  }
}

function renderAdminPanelHTML() {
  var studentsBadge = (adminStudents && adminStudents.length > 0)
    ? ' <span class="admin-tab-badge">' + adminStudents.length + '</span>'
    : '';
  var tabs =
    '<div class="admin-tabs">' +
    '<button class="admin-tab' +
    (adminActiveTab === "deadline" ? " active" : "") +
    '" onclick="adminSwitchTab(\'deadline\')">Deadline</button>' +
    '<button class="admin-tab' +
    (adminActiveTab === "sessions" ? " active" : "") +
    '" onclick="adminSwitchTab(\'sessions\')">' + (registrationMode === "regular" ? "Event" : "Sessions") + '</button>' +
    '<button class="admin-tab' +
    (adminActiveTab === "mode" ? " active" : "") +
    '" onclick="adminSwitchTab(\'mode\')">Mode</button>' +
    '<button class="admin-tab' +
    (adminActiveTab === "students" ? " active" : "") +
    '" onclick="adminSwitchTab(\'students\')">Students' + studentsBadge + '</button>' +
    '<button class="admin-tab' +
    (adminActiveTab === "results" ? " active" : "") +
    '" onclick="adminSwitchTab(\'results\')">Results</button>' +
    '<button class="admin-tab' +
    (adminActiveTab === "candidates" ? " active" : "") +
    '" onclick="adminSwitchTab(\'candidates\')">Candidates</button>' +
    '<button class="admin-tab' +
    (adminActiveTab === "bot" ? " active" : "") +
    '" onclick="adminSwitchTab(\'bot\')">Bot</button>' +
    "</div>";

  if (adminActiveTab === "bot") {
    return renderBotTabHTML(tabs);
  }

  if (adminActiveTab === "results") {
    return renderResultsTabHTML(tabs);
  }

  if (adminActiveTab === "candidates") {
    return renderCandidatesTabHTML(tabs);
  }

  if (adminActiveTab === "students") {
    var html =
      '<div class="admin-panel" style="max-width:600px"><div class="admin-title">Candidate roster</div>' +
      tabs;

    // Search input
    html += '<div class="student-search-wrap">' +
      '<svg class="student-search-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>' +
      '<input class="student-search" type="text" placeholder="Search by name or phone..." value="' + esc(adminStudentFilter) + '" oninput="adminStudentFilter=this.value;render()" />' +
      '</div>';

    if (adminStudentsLoading) {
      html +=
        '<div class="skeleton-row"><div><div class="skeleton-bar sk-name"></div><div class="skeleton-bar sk-meta"></div></div><div class="skeleton-bar sk-btn"></div></div>' +
        '<div class="skeleton-row"><div><div class="skeleton-bar sk-name"></div><div class="skeleton-bar sk-meta"></div></div><div class="skeleton-bar sk-btn"></div></div>' +
        '<div class="skeleton-row"><div><div class="skeleton-bar sk-name"></div><div class="skeleton-bar sk-meta"></div></div><div class="skeleton-bar sk-btn"></div></div>';
    } else if (adminStudentsError) {
      html += '<div class="err-banner">' + esc(adminStudentsError) + "</div>";
    } else if (adminStudents && adminStudents.length > 0) {
      var filteredStudents = adminStudents;
      if (adminStudentFilter) {
        var q = adminStudentFilter.toLowerCase();
        filteredStudents = adminStudents.filter(function (st) {
          var nm = (st.Name || st.name || "").toLowerCase();
          var ph = (st.Phone || st.phone || "").toLowerCase();
          var cn = String(st.CandidateNumber || st.candidatenumber || "").toLowerCase();
          return nm.indexOf(q) !== -1 || ph.indexOf(q) !== -1 || cn.indexOf(q) !== -1;
        });
      }
      if (filteredStudents.length === 0) {
        html += '<div style="text-align:center;color:var(--muted);font-size:13px;padding:2rem 0">No candidates match &ldquo;' + esc(adminStudentFilter) + '&rdquo;</div>';
      } else {
      var rosterParams = filteredStudents
        .map(function (st) {
          var ph = st.Phone || st.phone || "";
          var nm = st.Name || st.name || "";
          var slot = st.Session || st.session || "";

          var slotInfo = SLOTS.find(function (s) {
            return (
              sheetTime(s.label) === slot ||
              s.label === slot.replace(/ \(est\.\)$/, "")
            );
          });
          var sid = slotInfo ? slotInfo.id : "";
          var et = st.ExamType || st.examtype || null;
          if (et && et.toLowerCase() === "speaking") et = "speaking";
          else if (et && et.toLowerCase() === "main") et = "main";
          // Pull the explicit speaking-time string so cancellation can release
          // the right speak_HHMM pool. Strip the " (est.)" suffix here so the
          // onclick payload is the bare HH:MM label.
          var spk = String(st.SpeakingTime || st.speakingtime || "")
            .replace(/ \(est\.\)$/, "")
            .trim();

          return (
            '<div class="session-row" style="padding:12px;justify-content:space-between;align-items:center">' +
            '<div><div style="font-size:14px;font-weight:600;color:var(--text);margin-bottom:4px">' +
            esc(nm) + ' <span style="font-size:12px;color:var(--accent);font-weight:400">(Candidate ' + esc(st.CandidateNumber || st.candidatenumber || "N/A") + ')</span>' +
            "</div>" +
            '<div style="font-size:12px;color:var(--muted)">' +
            esc(ph) +
            " &bull; " +
            esc(slot) +
            (et ? " &bull; " + et : "") +
            (spk ? " &bull; speak " + esc(spk) : "") +
            "</div></div>" +
            '<button class="session-del" style="border:1px solid var(--red-border);color:var(--red);border-radius:4px;padding:4px 8px;font-size:11px;width:auto;height:auto" onclick="adminCancelStudent(\'' +
            scr(ph) +
            "','" +
            scr(sid) +
            "','" +
            scr(et || "") +
            "','" +
            scr(spk) +
            "')\">Cancel</button>" +
            "</div>"
          );
        })
        .join("");
      html +=
        '<div style="max-height:360px;overflow-y:auto;padding-right:4px">' +
        rosterParams +
        "</div>";
    } // close filteredStudents.length > 0
    } else {
      html +=
        '<div style="text-align:center;color:var(--muted);font-size:13px;padding:2rem 0">No candidates registered yet.</div>';
    }

    html +=
      '<button class="btn-secondary" style="margin-top:16px" onclick="closeAdmin()">Close</button>' +
      '<button class="btn-secondary" style="margin-top:4px;color:var(--red);border-color:var(--red-border)" onclick="adminLogout()">Log out</button></div>';
    return html;
  }

  if (adminActiveTab === "deadline") {
    var deadlineStr = deadline ? toLocalDatetimeString(deadline) : "";
    var currentDisplay = deadline
      ? '<div class="deadline-display">Current deadline: <strong>' + formatDeadline(deadline) + "</strong></div>"
      : '<div class="deadline-display" style="color:#888">No deadline set — registration is open.</div>';

    var testDateStr = testDate ? toLocalDateString(testDate) : "";
    var testDateDisplay = testDate
      ? '<div class="deadline-display" style="margin-top:4px">Test Date (Bot Reminders): <strong>' + formatTestDate(testDate) + '</strong> &bull; Auto-clear: <strong>' + cleanupDelayDays + ' days after</strong></div>'
      : '<div class="deadline-display" style="color:#888;margin-top:4px">No test date set for bot reminders.</div>';

    var allErrors = [deadlineLoadError, sessionConfigError].filter(Boolean).join(" | ");
    var errorHtml = allErrors ? '<div style="background:#FCEBEB;border:1px solid #F09595;border-radius:8px;padding:10px 14px;font-size:12px;color:#791F1F;margin-bottom:12px">⚠ ' + esc(allErrors) + "</div>" : "";
    
    return (
      '<div class="admin-panel">' +
      '<div class="admin-title">Settings</div>' +
      tabs +
      errorHtml +
      currentDisplay +
      testDateDisplay +
      
      '<div style="margin-top:16px"><label style="font-size:13px;font-weight:500;color:#555;display:block;margin-bottom:6px">Registration Close Deadline (Time)</label>' +
      '<input id="admin-deadline-input" class="admin-input" type="datetime-local" value="' + deadlineStr + '" min="' + toLocalDatetimeString(new Date()) + '" /></div>' +
      
      '<div style="margin-top:12px"><label style="font-size:13px;font-weight:500;color:#555;display:block;margin-bottom:6px">Actual Test Date (For Bot Reminders & Cleanup)</label>' +
      '<input id="admin-testdate-input" class="admin-input" type="date" value="' + testDateStr + '" /></div>' +

      '<div style="margin-top:12px"><label style="font-size:13px;font-weight:500;color:#555;display:block;margin-bottom:6px">Auto-Cleanup Delay (Days after test date)</label>' +
      '<input id="admin-cleanup-days-input" class="admin-input" type="number" min="0" value="' + cleanupDelayDays + '" /></div>' +
      
      '<div id="admin-save-status" class="admin-status"></div>' +
      '<button class="btn-primary" style="margin-top:12px" onclick="adminSaveDates()">Save Settings</button>' +
      '<button class="btn-danger" style="margin-top:8px;width:100%" onclick="adminClearDates()">Clear Both Dates</button>' +
      '<button class="btn-secondary" onclick="closeAdmin()">Close</button>' +
      '<button class="btn-secondary" style="margin-top:4px;color:var(--red);border-color:var(--red-border)" onclick="adminLogout()">Log out</button>' +
      "</div>"
    );
  }

  // Mode tab — Regular vs CDI.
  if (adminActiveTab === "mode") {
    var isRegular = registrationMode === "regular";
    return (
      '<div class="admin-panel"><div class="admin-title">Settings</div>' +
      tabs +
      '<div style="font-size:13px;color:var(--muted);margin-bottom:14px">Choose how students register for this event.</div>' +
      '<div class="mode-card' +
      (!isRegular ? " mode-on" : "") +
      '" onclick="adminSetMode(\'cdi\')">' +
      '<div class="mode-card-title">CDI (sessions)' +
      (!isRegular ? ' <span class="mode-badge">ACTIVE</span>' : "") +
      "</div>" +
      '<div class="mode-card-desc">Students choose from multiple session times you configure in the Sessions tab. Each session can be Main only or Main + Speaking via its own toggle.</div>' +
      "</div>" +
      '<div class="mode-card' +
      (isRegular ? " mode-on" : "") +
      '" onclick="adminSetMode(\'regular\')">' +
      '<div class="mode-card-title">Regular' +
      (isRegular ? ' <span class="mode-badge">ACTIVE</span>' : "") +
      "</div>" +
      '<div class="mode-card-desc">Single arrival time for every student. Students skip session-picking and go straight to the details form. No seat caps — deadline gates registration.</div>' +
      "</div>" +
      '<div id="admin-mode-status" class="admin-status"></div>' +
      '<button class="btn-secondary" onclick="closeAdmin()">Close</button>' +
      '<button class="btn-secondary" style="margin-top:4px;color:var(--red);border-color:var(--red-border)" onclick="adminLogout()">Log out</button></div>'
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
      '<div style="font-size:12px;color:var(--muted);margin-bottom:12px">Regular mode is active. Set one universal arrival time and any extra instructions students should see. The registration deadline lives in the Deadline tab.</div>' +
      '<div style="margin-top:12px"><label style="font-size:13px;font-weight:500;color:var(--text);display:block;margin-bottom:6px">Arrival datetime</label>' +
      '<input id="admin-regular-arrival" class="admin-input" type="datetime-local" value="' + esc(arrivalStr) + '" oninput="adminRegularDraft.arrivalAt = (function(v){ if(!v) return ""; var p = v.split(/[\\-T:]/); var d = new Date(+p[0], +p[1]-1, +p[2], +p[3], +p[4]); return isNaN(d.getTime()) ? "" : d.toISOString(); })(this.value)" />' +
      '</div>' +
      '<div style="margin-top:12px"><label style="font-size:13px;font-weight:500;color:var(--text);display:block;margin-bottom:6px">Extra instructions <span style="color:var(--muted);font-weight:400">(shown in confirmation + bot DMs)</span></label>' +
      '<textarea id="admin-regular-instructions" class="admin-input" rows="4" style="width:100%;resize:vertical" oninput="adminRegularDraft.instructions = this.value" placeholder="e.g. Bring two photos and your passport. Doors open 10 min before arrival.">' + esc(rcfg.instructions) + '</textarea>' +
      '</div>' +
      '<div id="admin-sessions-status" class="admin-status"></div>' +
      '<button class="btn-primary" style="margin-top:12px" onclick="adminSaveRegular()">Save event details</button>' +
      '<button class="btn-secondary" onclick="adminRegularDraft=null;render()">Discard changes</button>' +
      '<button class="btn-secondary" onclick="closeAdmin()">Close</button>' +
      '<button class="btn-secondary" style="margin-top:4px;color:var(--red);border-color:var(--red-border)" onclick="adminLogout()">Log out</button>' +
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

  var dayRow =
    '<div class="session-row" style="flex-direction:column;align-items:stretch;background:rgba(255,255,255,0.02)">' +
    '<div style="display:flex;align-items:center;gap:8px;width:100%;flex-wrap:wrap">' +
    '<span style="font-size:11px;color:var(--muted);font-weight:600;letter-spacing:.05em;text-transform:uppercase">Day window</span>' +
    '<span style="font-size:11px;color:var(--muted)">start</span>' +
    '<input class="session-input" type="text" maxlength="5" placeholder="HH:MM" value="' + esc(adminDayDraft.dayStart) + '" oninput="adminUpdateDay(\'dayStart\',this.value)" style="width:64px;flex:none" />' +
    '<span style="font-size:11px;color:var(--muted)">close</span>' +
    '<input class="session-input" type="text" maxlength="5" placeholder="HH:MM" value="' + esc(adminDayDraft.dayClose) + '" oninput="adminUpdateDay(\'dayClose\',this.value)" ' + (adminDayDraft.dayCloseOverride ? "" : "disabled") + ' style="width:64px;flex:none;opacity:' + (adminDayDraft.dayCloseOverride ? "1" : ".55") + '" />' +
    '<label style="display:flex;align-items:center;gap:6px;font-size:11px;color:var(--muted);cursor:pointer">' +
    '<input type="checkbox" ' + (adminDayDraft.dayCloseOverride ? "" : "checked") + ' onchange="adminToggleDerivedClose()" /> derive close from last main</label>' +
    '</div></div>';

  var rows = draft
    .map(function (s, i) {
      var canDelete = draft.length > 1;
      var topRow =
        '<div style="display:flex;align-items:center;gap:8px;width:100%;flex-wrap:wrap">' +
        '<span class="session-row-num">' + (i + 1) + "</span>" +
        '<input class="session-input" type="text" maxlength="8" placeholder="HH:MM" value="' + esc(s.label) + '" oninput="adminUpdateSession(' + i + ",'label',this.value)\" />" +
        '<input class="session-input" type="text" maxlength="12" placeholder="Period" value="' + esc(s.period || "") + '" oninput="adminUpdateSession(' + i + ',\'period\',this.value)" style="width:72px;flex:none" />' +
        '<input class="session-input seats-input" type="number" min="1" max="200" value="' + s.mainSeats + '" oninput="adminUpdateSession(' + i + ",'mainSeats',this.value)\" />" +
        '<span style="font-size:11px;color:var(--muted);white-space:nowrap">main seats</span>' +
        '<button class="session-del" onclick="adminDeleteSession(' + i + ')" ' + (canDelete ? "" : "disabled") + ">&#215;</button>" +
        "</div>";
      var detailRow =
        '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-top:8px;margin-top:8px;border-top:1px solid var(--border)">' +
        '<span style="font-size:11px;color:var(--muted)">Main duration</span>' +
        '<input class="session-input" type="number" min="15" max="600" value="' + s.mainDuration + '" oninput="adminUpdateSession(' + i + ",'mainDuration',this.value)\" style=\"width:72px\" />" +
        '<span style="font-size:11px;color:var(--muted)">min · buffer</span>' +
        '<input class="session-input" type="number" min="0" max="120" value="' + s.bufferMinutes + '" oninput="adminUpdateSession(' + i + ",'bufferMinutes',this.value)\" style=\"width:60px\" />" +
        '<span style="font-size:11px;color:var(--muted)">min</span>' +
        '</div>' +
        // Per-session "Speaking enabled" toggle. When off this session runs
        // L+R only — students skip the speaking grid step.
        '<div style="display:flex;align-items:center;gap:8px;padding-top:8px;margin-top:8px;border-top:1px dashed var(--border)">' +
        '<label style="display:flex;align-items:center;gap:6px;font-size:12px;font-weight:600;color:var(--speak);cursor:pointer">' +
        '<input type="checkbox" ' + (s.speakingEnabled !== false ? "checked" : "") + ' onchange="adminToggleSessionSpeaking(' + i + ')" /> &#127908; Speaking enabled' +
        '</label>' +
        '<span style="font-size:11px;color:var(--muted)">(off = L+R only for this session)</span>' +
        '</div>' +
        (s.speakingEnabled !== false
          ? '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-top:8px;margin-top:8px">' +
            '<span style="font-size:11px;color:var(--muted)">Slot length</span>' +
            '<input class="session-input" type="number" min="5" max="60" value="' + s.speakingDuration + '" oninput="adminUpdateSession(' + i + ",'speakingDuration',this.value)\" style=\"width:60px\" />" +
            '<span style="font-size:11px;color:var(--muted)">min · teachers</span>' +
            '<input class="session-input teach-input" type="number" min="0" max="20" value="' + s.teachers + '" oninput="adminUpdateSession(' + i + ",'teachers',this.value)\" />" +
            '<span style="font-size:11px;color:var(--muted)">in parallel</span>' +
            '</div>'
          : "");
      return (
        '<div class="session-row" id="srow-' + i + '" style="flex-direction:column;align-items:stretch">' +
        topRow +
        detailRow +
        "</div>"
      );
    })
    .join("");

  return (
    '<div class="admin-panel">' +
    '<div class="admin-title">Settings</div>' +
    tabs +
    '<div style="font-size:12px;color:var(--muted);margin-bottom:12px">Edit session times, capacity, and durations. The speaking grid is generated automatically from these settings.</div>' +
    dayRow +
    rows +
    '<button class="add-session-btn" onclick="adminAddSession()">+ Add session</button>' +
    feasibilityHtml +
    '<div id="admin-sessions-status" class="admin-status"></div>' +
    '<button class="btn-primary" style="margin-top:12px" onclick="adminSaveSessions()">Save sessions</button>' +
    '<button class="btn-secondary" onclick="adminSessionDraft=null;adminDayDraft=null;render()">Discard changes</button>' +
    '<button class="btn-secondary" onclick="closeAdmin()">Close</button>' +
    '<button class="btn-secondary" style="margin-top:4px;color:var(--red);border-color:var(--red-border)" onclick="adminLogout()">Log out</button>' +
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

var adminResultsList = null;
var adminResultsLoading = false;
var adminResultsStatus = "";

async function adminLoadResults() {
  adminResultsLoading = true;
  render();
  try {
    var res = await fetch("/api?sheet=Results", {
      headers: { "X-Admin-Hash": adminAuthHash() },
    });
    if (res.ok) {
      adminResultsList = await res.json();
    } else {
      adminResultsList = [];
    }
  } catch (e) {
    adminResultsList = [];
  }
  adminResultsLoading = false;
  render();
}

async function adminSendResultsNotifications() {
  if (!confirm("Are you sure you want to send Telegram score notifications to candidates with evaluated results?")) return;
  adminResultsStatus = "Sending notifications to candidates via Telegram...";
  render();
  try {
    var adminHash = adminAuthHash();
    var res = await fetch("/api/admin/send-results-notifications", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-admin-hash": adminHash
      }
    });
    if (res.ok) {
      var data = await res.json();
      adminResultsStatus = "✅ Successfully sent notifications to " + data.sentCount + " candidate(s)!";
    } else {
      adminResultsStatus = "❌ Failed to send score notifications. Please check admin authorization.";
    }
  } catch (e) {
    adminResultsStatus = "❌ Error: " + e.message;
  }
  render();
}

function renderResultsTabHTML(tabs) {
  var html =
    '<div class="admin-panel" style="max-width:850px"><div class="admin-title">Candidate Band Score Results</div>' +
    tabs;

  if (adminResultsStatus) {
    html += '<div class="banner" style="background:rgba(14,165,233,0.12);color:#0284c7;padding:10px 14px;border-radius:8px;margin-bottom:16px;font-size:13px;font-weight:600">' + esc(adminResultsStatus) + '</div>';
  }

  html += '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;gap:12px;flex-wrap:wrap">' +
    '<div><button class="btn-primary" onclick="adminSendResultsNotifications()" style="padding:8px 14px;font-size:13px">📤 Send Score Notifications to Candidates</button></div>' +
    '<div><button class="btn-secondary" onclick="adminLoadResults()" style="padding:6px 12px;font-size:12px">🔄 Refresh Results</button></div>' +
    '</div>';

  if (adminResultsLoading) {
    html += '<div style="text-align:center;padding:24px;color:var(--muted)">Loading recorded results...</div>';
  } else if (!adminResultsList || adminResultsList.length === 0) {
    html += '<div style="text-align:center;padding:24px;color:var(--muted);background:var(--border2);border-radius:8px">No candidate band scores recorded in Results sheet yet.</div>';
  } else {
    html += '<div style="overflow-x:auto"><table class="results-table" style="width:100%;border-collapse:collapse;font-size:13px">' +
      '<thead><tr style="border-bottom:2px solid var(--border);text-align:left;color:var(--muted)">' +
      '<th style="padding:8px">Candidate No</th>' +
      '<th style="padding:8px">Name</th>' +
      '<th style="padding:8px">Listening</th>' +
      '<th style="padding:8px">Reading</th>' +
      '<th style="padding:8px">Writing</th>' +
      '<th style="padding:8px">Speaking</th>' +
      '<th style="padding:8px">Overall</th>' +
      '<th style="padding:8px">Date</th>' +
      '</tr></thead><tbody>';

    for (var i = 0; i < adminResultsList.length; i++) {
      var r = adminResultsList[i];
      html += '<tr style="border-bottom:1px solid var(--border)">' +
        '<td style="padding:8px"><code>' + esc(r.CandidateNumber) + '</code></td>' +
        '<td style="padding:8px;font-weight:600">' + esc(r.Name) + '</td>' +
        '<td style="padding:8px">' + esc(r.Listening || r.ListeningBandScore || '-') + '</td>' +
        '<td style="padding:8px">' + esc(r.Reading || r.ReadingBandScore || '-') + '</td>' +
        '<td style="padding:8px">' + esc(r.Writing || r.WritingBandScore || '-') + '</td>' +
        '<td style="padding:8px">' + esc(r.Speaking || r.SpeakingBandScore || '-') + '</td>' +
        '<td style="padding:8px;font-weight:700;color:var(--accent)">' + esc(r.Overall || r.OverallBandScore || '-') + '</td>' +
        '<td style="padding:8px;font-size:11px;color:var(--muted)">' + esc(r.Timestamp || '') + '</td>' +
        '</tr>';
    }

    html += '</tbody></table></div>';
  }

  html += '</div>';
  return html;
}

function adminSwitchTab(tab) {
  adminActiveTab = tab;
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

function adminUpdateSession(index, field, value) {
  if (!adminSessionDraft) return;
  if (ADMIN_NUMERIC_FIELDS[field]) {
    if (value === "" || value === null) {
      adminSessionDraft[index][field] = field === "teachers" || field === "bufferMinutes" ? 0 : 1;
    } else {
      adminSessionDraft[index][field] = Number(value);
    }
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
  if (s.speakingEnabled && (!s.teachers || s.teachers < 1)) s.teachers = 1;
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

async function adminSaveSessions() {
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
    await saveSessionConfig(configToSave);
    if (adminDayDraft) {
      try {
        await saveDayConfig(adminDayDraft);
        dayConfig.dayStart = adminDayDraft.dayStart;
        dayConfig.dayClose = adminDayDraft.dayClose;
        dayConfig.dayCloseOverride = !!adminDayDraft.dayCloseOverride;
      } catch (e) {
        console.warn("Day config save failed (non-fatal):", e);
      }
    }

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
      statusEl.textContent = "Dates & settings saved successfully!";
      statusEl.className = "admin-status ok";
    }
    setTimeout(function() { render(); }, 1200);
  } catch (e) {
    if (statusEl) {
      statusEl.textContent = "Save failed: " + e.message;
      statusEl.className = "admin-status err";
    }
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Save Settings"; }
  }
}

async function adminClearDates() {
  var statusEl = document.getElementById("admin-save-status");
  var btn = document.querySelector(".admin-panel .btn-danger");
  if (btn) { btn.disabled = true; btn.textContent = "Clearing…"; }
  try {
    // Clear both from Cloudflare in 1 batched call
    await fetch(API + "?sheet=Settings", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Admin-Hash": adminAuthHash() },
      body: JSON.stringify({ data: { Settings: { deadline: "", test_date: "" } } })
    });
    
    deadline = null;
    testDate = null;
    if (statusEl) {
      statusEl.textContent = "Both dates cleared!";
      statusEl.className = "admin-status ok";
    }
    setTimeout(function() { render(); }, 1200);
  } catch (e) {
    if (statusEl) { statusEl.textContent = "Clear failed."; statusEl.className = "admin-status err"; }
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Clear Both Dates"; }
  }
}

// Navigate history state (Mobile Back Button fix)
window.addEventListener("popstate", function(e) {
  if (e.state && typeof e.state.step === 'number') {
    step = e.state.step;
    // Regular mode has no step 1 (the session picker). A stale history entry
    // from before a mode switch can point there — land on the real home instead
    // so Back doesn't show the CDI session list in Regular mode.
    if (step === 1 && registrationMode === "regular") step = homeStep();
    render();
  } else if (location.hash === "#/admin" || location.hash === "#/history" || /^#step\d+$/.test(location.hash)) {
    // Entry without our history state (initial load of a deep link): honour the
    // hash instead of dropping the visitor on the home screen.
    routeFromHash();
  } else {
    // If no state (loaded root), route to the mode-appropriate home.
    step = homeStep();
    render();
  }
});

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

  return (
    '<div class="admin-panel" style="max-width:680px">' +
    '<div class="admin-title">Bot</div>' +
    tabs +
    subtabs +
    '<div id="admin-bot-body" role="tabpanel" aria-label="' +
      esc((BOT_SUBTABS.filter(function (t) { return t.id === adminBotSubtab; })[0] || {}).label || "Bot") + '">' +
    body + '</div>' +
    '<button class="btn-secondary" onclick="closeAdmin()">Close</button>' +
    '<button class="btn-secondary" style="margin-top:4px;color:var(--red);border-color:var(--red-border)" onclick="adminLogout()">Log out</button>' +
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
    'Tokens: <code>{name}</code> in reminder header; <code>{alarm}</code> in reminder tips.' +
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
      headers: { "Content-Type": "application/json", "X-Admin-Hash": adminAuthHash() },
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
      headers: { "X-Admin-Hash": adminAuthHash() },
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
      headers: { "Content-Type": "application/json", "X-Admin-Hash": adminAuthHash() },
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
      headers: { "Content-Type": "application/json", "X-Admin-Hash": adminAuthHash() },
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
      headers: { "Content-Type": "application/json", "X-Admin-Hash": adminAuthHash() },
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
    var res = await fetch(API + "/admin/broadcasts", { headers: { "X-Admin-Hash": adminAuthHash() } });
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
    'Compose a one-off broadcast to all linked Telegram users. HTML tags allowed. ' +
    'Audience filters (per session/exam type/school) are wired but UI is TODO — ships with "all linked".' +
    '</div>' +
    '<textarea id="bot-broadcast-text" class="admin-input" rows="6" placeholder="Type your message…" ' +
    'style="font-family:inherit;font-size:13px;resize:vertical;width:100%;box-sizing:border-box" ' +
    'oninput="adminBotBroadcastText=this.value">' + esc(adminBotBroadcastText) + '</textarea>' +
    '<div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">' +
    '<button class="btn-secondary" style="margin:0;padding:8px 14px;font-size:12px" onclick="adminBotBroadcastPreview()">Preview to me only</button>' +
    '<button class="btn-primary" style="margin:0;padding:8px 14px;font-size:12px" onclick="adminBotBroadcastSend()" ' + (inFlight ? 'disabled' : '') + '>Send to all linked users</button>' +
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
      headers: { "X-Admin-Hash": adminAuthHash() },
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
      headers: { "Content-Type": "application/json", "X-Admin-Hash": adminAuthHash() },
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
      headers: { "Content-Type": "application/json", "X-Admin-Hash": adminAuthHash() },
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
    var pr = await fetch(API + "/admin/broadcast-preview-count?audience=" + encodeURIComponent(JSON.stringify(adminBotBroadcastAudience)), { headers: { "X-Admin-Hash": adminAuthHash() } });
    if (pr.ok) { var pd = await pr.json(); count = pd.count || 0; }
  } catch (e) {}
  if (!confirm("Send this message to " + count + " linked users?")) return;
  var statusEl = document.getElementById("bot-broadcast-status");
  if (statusEl) { statusEl.textContent = "Starting…"; statusEl.className = "admin-status"; }
  try {
    var res = await fetch(API + "/admin/broadcast", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Admin-Hash": adminAuthHash() },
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
      headers: { "X-Admin-Hash": adminAuthHash() },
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
    fetch(API + "/admin/broadcast/" + adminBotActiveBroadcastId, { headers: { "X-Admin-Hash": adminAuthHash() } })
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
    'Define when the daily reminder fires. The cron runs hourly and triggers each active entry once when (test date − hours) lands in the current hour.' +
    '</div>' +
    rows +
    '<button class="add-session-btn" onclick="adminBotAddSched()">+ Add schedule</button>' +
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
      headers: { "Content-Type": "application/json", "X-Admin-Hash": adminAuthHash() },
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
    var res = await fetch(API + "/admin/bot-stats", { headers: { "X-Admin-Hash": adminAuthHash() } });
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
    ? ns.label + ' — ' + String(ns.fireAt).slice(0, 16).replace('T', ' ') + ' UTC'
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
// RESULT HISTORY (#/history) — a candidate's own tests and scores across every
// candidate number they have had. Number + phone, the same proof the bot asks for.
// ============================================================
var historyState = { cn: "", phone: "", loading: false, error: "", data: null };

function historyScoreCell(v) {
  return '<td style="padding:8px;text-align:center">' + esc(v == null || v === "" ? "-" : v) + "</td>";
}

function historyStatsHTML(stats, testsLeft) {
  if (!stats || !stats.tests) return "";
  var cards = [["Tests taken", String(stats.tests)]];
  var names = [["Overall", "Overall"], ["Listening", "Listening"], ["Reading", "Reading"], ["Writing", "Writing"], ["Speaking", "Speaking"]];
  for (var i = 0; i < names.length; i++) {
    var st = stats[names[i][0]];
    if (st) cards.push([names[i][1] + " average", String(st.average) + '<span style="font-size:11px;color:var(--muted)"> · best ' + esc(st.best) + "</span>"]);
  }
  if (typeof testsLeft === "number") cards.push(["New tests left", String(testsLeft)]);
  var html = '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin:16px 0">';
  for (var c = 0; c < cards.length; c++) {
    html += '<div style="border:1px solid var(--border);border-radius:10px;padding:10px 12px">' +
      '<div style="font-size:11px;color:var(--muted)">' + esc(cards[c][0]) + "</div>" +
      '<div style="font-size:20px;font-weight:700">' + cards[c][1] + "</div></div>";
  }
  return html + "</div>";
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
  var h = historyState;
  var html = '<div class="admin-panel" style="max-width:760px;margin:0 auto">' +
    '<div class="admin-title">My results history</div>' +
    '<p style="color:var(--muted);font-size:14px;margin:4px 0 16px">Enter your candidate number and the phone number you registered with. You will see every mock test you have taken here, including those under earlier candidate numbers.</p>' +
    '<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end">' +
    '<label style="flex:1;min-width:160px;font-size:13px">Candidate number<input id="hist-cn" inputmode="numeric" autocomplete="off" value="' + esc(h.cn) + '" style="display:block;width:100%;margin-top:4px" /></label>' +
    '<label style="flex:1;min-width:160px;font-size:13px">Phone<input id="hist-phone" inputmode="tel" autocomplete="tel" value="' + esc(h.phone) + '" placeholder="+998 90 123 45 67" style="display:block;width:100%;margin-top:4px" /></label>' +
    '<button class="btn-primary" onclick="historyLookup()"' + (h.loading ? " disabled" : "") + ">" + (h.loading ? "Loading…" : "Show my results") + "</button>" +
    "</div>";
  if (h.error) html += '<div class="err-banner" style="margin-top:14px">' + esc(h.error) + "</div>";
  if (h.data) {
    if (h.data.name) html += '<div style="margin-top:18px;font-weight:700;font-size:16px">' + esc(h.data.name) + "</div>";
    html += historyStatsHTML(h.data.stats, h.data.testsLeft);
    html += h.data.results.length
      ? historyTableHTML(h.data.results, false)
      : '<div style="padding:18px;color:var(--muted)">No results recorded yet.</div>';
  }
  html += '<div style="margin-top:18px"><a href="#step1" onclick="step=homeStep();render();return false">← Back to registration</a></div>';
  return html + "</div>";
}

async function historyLookup() {
  var cnEl = document.getElementById("hist-cn");
  var phEl = document.getElementById("hist-phone");
  historyState.cn = cnEl ? cnEl.value.trim() : "";
  historyState.phone = phEl ? phEl.value.trim() : "";
  historyState.error = "";
  historyState.data = null;
  if (!historyState.cn || historyState.phone.replace(/\D/g, "").length < 9) {
    historyState.error = "Enter your candidate number and full phone number.";
    render();
    return;
  }
  historyState.loading = true;
  render();
  try {
    var res = await fetch("/api/history?cn=" + encodeURIComponent(historyState.cn) + "&phone=" + encodeURIComponent(historyState.phone));
    var data = await res.json().catch(function () { return null; });
    if (res.ok && data && data.ok) historyState.data = data;
    else if (res.status === 404) historyState.error = "No candidate with this number and phone. Check both and try again.";
    else historyState.error = "Could not load results. Please try again.";
  } catch (e) {
    historyState.error = "No connection. Please try again.";
  }
  historyState.loading = false;
  render();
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
    var res = await fetch("/api/admin/candidates", { headers: { "X-Admin-Hash": adminAuthHash() } });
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
    '<input class="student-search" type="text" placeholder="Search by name, phone or candidate number..." value="' + esc(adminCandidatesFilter) + '" oninput="adminCandidatesFilter=this.value;render()" style="flex:1;min-width:220px" />' +
    '<button class="btn-secondary" onclick="adminLoadCandidates()" style="padding:6px 12px;font-size:12px">🔄 Refresh</button></div>';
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
