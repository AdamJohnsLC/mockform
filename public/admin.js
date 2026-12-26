// Admin console: roster, results and the bot's connection page.
// Loaded before app.js; uses its helpers (esc, render, showToast, ...) when called.

var adminStudents = null; // roster rows, newest first
var adminStudentsLoading = false;
var adminStudentsError = "";
var roster = { holdMinutes: 60, testDate: "", filter: "all", sort: "new", open: "", busy: false, link: "" };

async function adminApi(path, body) {
  var res = await fetch("/api/admin/" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  var data = await res.json().catch(function () { return null; });
  if (!res.ok || !data || data.ok === false) {
    throw new Error((data && data.error) || (res.status === 403 ? "Please log in again" : "The server answered " + res.status));
  }
  return data;
}

async function adminCopy(text, done) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(done, "success");
  } catch (e) {
    window.prompt("Copy this:", text);
  }
}

// ============================================================
// ROSTER
// ============================================================
async function adminLoadStudents(force, quiet) {
  if (!force && adminStudents !== null && Date.now() - adminStudentsLoadedAt < 30000) return;
  if (!quiet) {
    adminStudentsLoading = true;
    adminStudentsError = "";
    render();
  }
  try {
    var data = await adminApi("roster");
    adminStudentsError = "";
    roster.holdMinutes = data.holdMinutes;
    roster.testDate = data.testDate;
    adminStudents = data.rows.map(function (r) {
      return Object.assign({ CandidateNumber: r.cn, Name: r.name }, r);
    }).reverse();
    adminStudentsLoadedAt = Date.now();
  } catch (e) {
    if (!quiet) adminStudentsError = "The list could not be loaded: " + e.message;
  }
  adminStudentsLoading = false;
  render();
}

var ROSTER_FILTERS = [
  ["all", "All", function () { return true; }],
  ["held", "Not confirmed", function (r) { return !r.confirmed; }],
  ["notg", "Not on Telegram", function (r) { return r.telegram === "none"; }],
  ["phone", "Check the phone", function (r) { return !!r.phoneIssue; }],
  ["coming", "Said they will come", function (r) { return r.attending === "yes"; }],
  ["silent", "No answer yet", function (r) { return r.confirmed && r.attending !== "yes"; }],
];

function rosterRows() {
  var q = String(adminStudentFilter || "").trim().toLowerCase();
  var digits = q.replace(/\D/g, "").replace(/^998(?=\d)/, "");
  var test = ROSTER_FILTERS.filter(function (f) { return f[0] === roster.filter; })[0][2];
  var rows = (adminStudents || []).filter(function (r) {
    if (!test(r)) return false;
    return !q || r.name.toLowerCase().indexOf(q) !== -1 || r.session.indexOf(q) !== -1 ||
      (digits.length > 1 && (r.phone.indexOf(digits) !== -1 || r.cn.indexOf(digits) !== -1));
  });
  if (roster.sort === "name") rows.sort(function (a, b) { return a.name.localeCompare(b.name); });
  if (roster.sort === "time") rows.sort(function (a, b) { return a.session.localeCompare(b.session) || a.name.localeCompare(b.name); });
  if (roster.sort === "speak") {
    rows.sort(function (a, b) { return (a.speak || "99").localeCompare(b.speak || "99") || a.name.localeCompare(b.name); });
  }
  return rows;
}

function rosterSet(key, value) { roster[key] = value; render(); }

function rosterChips(r) {
  var tg = { verified: ["ok", "Telegram, number confirmed"], linked: ["", "On Telegram"], none: ["warn", "Not on Telegram"] }[r.telegram];
  var chips = [tg];
  if (!r.confirmed) chips.push(["warn", "Seat held, not confirmed"]);
  else if (r.attending === "yes") chips.push(["ok", "Will come"]);
  if (r.hasResult) chips.push(["", "Has a result"]);
  if (r.sharedPhone) chips.push(["", "Phone used twice"]);
  return chips.map(function (c) { return '<span class="chip ' + c[0] + '">' + c[1] + "</span>"; }).join("");
}

function rosterRowHTML(r) {
  var open = roster.open === r.cn;
  var html = '<li class="ro' + (open ? " open" : "") + '" data-key="' + esc(r.cn) + '"><div class="ro-top">' +
    '<div class="ro-who"><strong>' + esc(r.name || "(no name)") + '</strong><span class="ro-cn">' + esc(r.cn) + "</span></div>" +
    '<div class="ro-phone"><a href="tel:+998' + esc(r.phone) + '">' + esc(r.phoneLabel) + '</a><button type="button" class="ro-copy" aria-label="Copy the phone of ' + esc(r.name) + '" onclick="adminCopy(\'+998' + esc(r.phone) + "\','Phone copied')\">Copy</button>" +
    (r.phoneIssue ? '<span class="ro-issue">' + esc(r.phoneIssue) + "</span>" : "") + "</div>" +
    '<div class="ro-time">' + esc(r.session) + (r.speak ? "<span>speaking " + esc(r.speak) + "</span>" : "<span>no speaking</span>") + "</div>" +
    '<button class="ro-btn" aria-expanded="' + open + '" onclick="rosterToggle(\'' + esc(r.cn) + '\')">' + (open ? "Close" : "Manage") + "</button></div>" +
    '<div class="ro-chips">' + rosterChips(r) + "</div>";
  if (!open) return html + "</li>";
  var on = r.telegram !== "none";
  var act = function (action, label, cls) {
    return '<button class="ro-btn ' + (cls || "") + '" onclick="rosterAct(\'' + action + "')\"" + (roster.busy ? " disabled" : "") + ">" + label + "</button>";
  };
  html += '<div class="ro-more">' +
    '<div class="ro-form"><label>Name<input id="ro-name" class="admin-input" value="' + esc(r.name) + '"></label>' +
    '<label>Phone<input id="ro-phone" class="admin-input" type="tel" value="' + esc(r.phoneLabel) + '"></label>' +
    '<label>School<input id="ro-school" class="admin-input" value="' + esc(r.school) + '"></label>' + act("update", "Save") + "</div>" +
    (on
      ? '<div class="ro-form"><label class="wide">Message in Telegram<textarea id="ro-text" class="admin-input" rows="2" maxlength="3500"></textarea></label>' + act("message", "Send") + "</div>"
      : '<p class="ro-note">This candidate has not opened the bot, so reminders do not reach them. Send them their link or call them.</p>') +
    '<div class="ro-acts">' +
    (r.confirmed ? "" : act("confirm", "Confirm the seat")) +
    (r.link ? act("link", "Copy their bot link") : "") +
    (on && r.confirmed ? act("remind", "Send the reminder now") : "") +
    (r.hasResult && r.telegram === "verified" ? act("send-result", "Send their result") : "") +
    act("results-link", "Copy a results link") +
    act("cancel", "Cancel the seat", "danger") + "</div>" +
    (roster.link ? '<p class="ro-note">Results link, for one person, works once within 7 days:<br><code>' + esc(roster.link) + "</code></p>" : "") +
    "</div>";
  return html + "</li>";
}

function rosterToggle(cn) {
  roster.open = roster.open === cn ? "" : cn;
  roster.link = "";
  render();
}

async function rosterAct(action) {
  var r = adminStudents.filter(function (x) { return x.cn === roster.open; })[0];
  if (!r || roster.busy) return;
  if (action === "link") return adminCopy(r.link, "Bot link copied. Send it only to " + r.name);
  var body = { cn: r.cn, action: action };
  if (action === "update") {
    body.name = document.getElementById("ro-name").value;
    body.phone = document.getElementById("ro-phone").value;
    body.school = document.getElementById("ro-school").value;
  }
  if (action === "message") {
    body.text = document.getElementById("ro-text").value.trim();
    if (!body.text) return showToast("Type a message first", "info");
  }
  if (action === "cancel" && !confirm("Cancel the seat of " + r.name + "? The seat becomes free at once" + (r.telegram === "none" ? "." : ", and the candidate is told in Telegram."))) return;
  roster.busy = true;
  var done = { update: "Saved", message: "Message sent", confirm: "Seat confirmed", remind: "Reminder sent", "send-result": "Result sent", cancel: "Seat cancelled" };
  try {
    var data = await adminApi("candidate", body);
    roster.busy = false;
    if (action === "results-link") {
      roster.link = data.link;
      render();
      return adminCopy(data.link, "Results link copied. Send it only to " + r.name);
    }
    showToast(done[action], "success");
    if (action === "message") document.getElementById("ro-text").value = "";
    if (action === "cancel") {
      roster.open = "";
      loadSeats();
    }
    if (/^(update|confirm|cancel)$/.test(action)) await adminLoadStudents(true);
  } catch (e) {
    roster.busy = false;
    showToast(e.message, "error");
  }
}

function rosterCopyPhones() {
  var phones = rosterRows().map(function (r) { return "+998" + r.phone; }).filter(function (p, i, a) { return p.length === 13 && a.indexOf(p) === i; });
  if (!phones.length) return showToast("No phone numbers in this list", "info");
  adminCopy(phones.join("\n"), phones.length + " phone numbers copied");
}

function rosterDownload() {
  var cell = function (v) {
    v = String(v == null ? "" : v);
    if (/^[=+\-@\t]/.test(v)) v = "'" + v; // a name must never run as a formula
    return '"' + v.replace(/"/g, '""') + '"';
  };
  var lines = [["Candidate number", "Name", "Phone", "Session", "Speaking", "School", "Confirmed", "Telegram", "Coming", "Registered"]];
  rosterRows().forEach(function (r) {
    lines.push([r.cn, r.name, r.phoneLabel.replace("+", ""), r.session, r.speak, r.school, r.confirmed ? "yes" : "no",
      { verified: "number confirmed", linked: "yes", none: "no" }[r.telegram], r.attending, r.registeredAt.slice(0, 16).replace("T", " ")]);
  });
  var blob = new Blob(["\ufeff" + lines.map(function (l) { return l.map(cell).join(","); }).join("\r\n")], { type: "text/csv" });
  var a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "candidates-" + new Date().toISOString().slice(0, 10) + ".csv";
  a.click();
  setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
}

function renderRosterTabHTML(tabs) {
  var html = '<div class="admin-panel" style="max-width:none"><div class="admin-title">Registrations</div>' + tabs;
  if (adminStudentsError) html += '<div class="err-banner">' + esc(adminStudentsError) + "</div>";
  if (!adminStudents) {
    return html + (adminStudentsLoading ? '<div class="skeleton-row"><div class="skeleton-bar sk-name"></div></div><div class="skeleton-row"><div class="skeleton-bar sk-name"></div></div>' : "") + "</div>";
  }
  if (!adminStudents.length) return html + '<p class="ro-empty">Nobody has registered yet.</p></div>';
  html += '<div class="ro-tools"><input id="roster-q" class="student-search" type="search" aria-label="Search the roster" placeholder="Name, phone, number or time" value="' + esc(adminStudentFilter) + '" oninput="adminStudentFilter=this.value;render()">' +
    '<select class="admin-input" aria-label="Sort" onchange="rosterSet(\'sort\',this.value)">' +
    [["new", "Newest first"], ["name", "By name"], ["time", "By session"], ["speak", "By speaking time"]].map(function (o) {
      return '<option value="' + o[0] + '"' + (roster.sort === o[0] ? " selected" : "") + ">" + o[1] + "</option>";
    }).join("") + "</select>" +
    '<button class="ro-btn" onclick="rosterCopyPhones()">Copy phones</button><button class="ro-btn" onclick="rosterDownload()">Download list</button>' +
    '<button class="ro-btn" onclick="adminLoadStudents(true)"' + (adminStudentsLoading ? " disabled" : "") + ">Refresh</button></div>";
  html += '<div class="ro-filters" role="group" aria-label="Filter">' + ROSTER_FILTERS.map(function (f) {
    var n = adminStudents.filter(f[2]).length;
    return '<button aria-pressed="' + (roster.filter === f[0]) + '" onclick="rosterSet(\'filter\',\'' + f[0] + "')\"" + (n || f[0] === "all" ? "" : " disabled") + ">" + f[1] + " <b>" + n + "</b></button>";
  }).join("") + "</div>";
  var rows = rosterRows();
  if (roster.filter === "held") html += '<p class="ro-note">Seats that are not confirmed within ' + esc(roster.holdMinutes) + " minutes become free again.</p>";
  html += rows.length ? '<ul class="ro-list">' + rows.map(rosterRowHTML).join("") + "</ul>" : '<p class="ro-empty">No candidate matches.</p>';
  return html + "</div>";
}

// ============================================================
// RESULTS
// ============================================================
var adminResultsList = null;
var adminResultsLoading = false;
var adminResultsStatus = "";
var adminResultsQuery = "";
var adminResultsUnreached = [];

// Live: every part a candidate hands in shows up here within seconds.
var adminLive = null;
var adminLiveSeen = {};
async function adminLiveTick() {
  if (step !== 99 || adminActiveTab !== "results" || document.hidden) return;
  try {
    adminLive = (await adminApi("live")).live;
    var box = document.getElementById("ro-live");
    if (box) box.innerHTML = liveHTML();
  } catch (e) {}
}
setInterval(adminLiveTick, 5000);
document.addEventListener("visibilitychange", adminLiveTick);

function liveHTML() {
  if (!adminLive) return "";
  var since = Date.now() - 12 * 3600 * 1000;
  var list = adminLive.filter(function (e) { return Date.parse(e.at) > since; });
  if (!list.length) return '<p class="live-none">Nobody has handed in a part in the last 12 hours. New results appear here by themselves.</p>';
  var part = function (e, key, name, band, raw) {
    var on = e.stages[key], t = on ? new Date(on).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "";
    var got = key === "done" ? !!on : band && band !== "-";
    return '<span class="live-part' + (got ? " on" : "") + '"><i></i><span>' + name + "</span><b>" + (key === "done" ? (on ? "Finished" : "\u2013") : got ? esc(band) : "\u2013") + "</b><small>" +
      (key !== "done" && raw !== null && raw !== undefined ? raw + " of 40" : "") + (t ? (key !== "done" && raw !== null && raw !== undefined ? ", " : "") + t : "") + "</small></span>";
  };
  return '<ul class="live-list">' + list.map(function (e) {
    var id = e.CandidateNumber + "|" + e.TestID, fresh = adminLiveSeen[id] !== e.at;
    adminLiveSeen[id] = e.at;
    return '<li class="live-row' + (fresh ? " fresh" : "") + '"><span class="live-who"><strong>' + esc(e.Name || "Not registered") + "</strong><small>" + esc(e.CandidateNumber) + " \u00b7 " + esc(e.test) + "</small></span>" +
      part(e, "listening", "Listening", e.Listening, e.ListeningRaw) + part(e, "reading", "Reading", e.Reading, e.ReadingRaw) + part(e, "done", "Writing", "", null) + "</li>";
  }).join("") + "</ul>";
}

async function adminLoadResults() {
  adminLiveTick();
  adminResultsLoading = true;
  render();
  try {
    var res = await fetch("/api?sheet=Results");
    if (!res.ok) throw new Error("The server answered " + res.status);
    adminResultsList = await res.json();
    adminResultsStatus = "";
  } catch (e) {
    adminResultsStatus = "Results could not be loaded: " + e.message;
  }
  adminResultsLoading = false;
  render();
}

async function adminSendResults(all) {
  if (all && !confirm("Send every candidate their scores again, also those who already received them?")) return;
  var started = Date.now(), sent = 0, asked = 0, data, first = true;
  adminResultsLoading = true;
  adminResultsStatus = "Reading the newest marks from the sheet…";
  render();
  try {
    do {
      // Sent in small groups; the sheet is read only once.
      data = await adminApi("send-results-notifications", { all: all, since: started, refresh: first });
      first = false;
      sent += data.sentCount;
      asked += data.asked;
      adminResultsStatus = "Sending… " + (sent + asked) + " done, " + data.remaining + " to go";
      render();
    } while (data.remaining > 0 && data.sentCount + data.asked + data.failed > 0);
    adminResultsUnreached = data.noTelegram;
    var parts = [sent ? "Scores sent to " + sent + (sent === 1 ? " candidate" : " candidates") : "No new scores to send"];
    if (asked) parts.push(asked + " asked to confirm their phone number first");
    if (data.failed) parts.push(data.failed + " not delivered (the bot is blocked, or Telegram refused)");
    adminResultsStatus = parts.join(". ") + ".";
  } catch (e) {
    adminResultsStatus = "Stopped after " + sent + " sent: " + e.message;
  }
  await (async function (note) { await adminLoadResults(); adminResultsStatus = note; render(); })(adminResultsStatus);
}

async function adminResultAct(cn, action) {
  try {
    var data = await adminApi("candidate", { cn: cn, action: action });
    if (action === "results-link") adminCopy(data.link, "Link for No. " + cn + " copied. It works once, within 7 days");
    else showToast("Result sent to No. " + cn, "success");
  } catch (e) { showToast(e.message, "error"); }
}

function renderResultsTabHTML(tabs) {
  var html = '<div class="admin-panel" style="max-width:none"><div class="admin-title">Results</div>' + tabs +
    '<p style="margin:4px 0 16px"><a class="ro-btn strong" style="display:inline-flex;align-items:center;text-decoration:none" href="/results">Open the results page</a> <a class="ro-btn" style="display:inline-flex;align-items:center;text-decoration:none" href="/teacher">Mark Writing and Speaking</a></p>' +
    '<p class="ro-note">Candidates see scores on the results page with their number and phone, or in a chat that has confirmed the registered phone number. For someone who changed their number, copy a results link and send it to them yourself.</p>' +
    '<div class="ro-tools"><button class="ro-btn strong" onclick="adminSendResults(false)"' + (adminResultsLoading ? " disabled" : "") + ">Send new results</button>" +
    '<button class="ro-btn" onclick="adminSendResults(true)"' + (adminResultsLoading ? " disabled" : "") + ">Send all again</button>" +
    '<button class="ro-btn" onclick="adminLoadResults()"' + (adminResultsLoading ? " disabled" : "") + ">Refresh</button>" +
    '<input id="results-q" class="student-search" type="search" aria-label="Search results" placeholder="Name or number" value="' + esc(adminResultsQuery) + '" oninput="adminResultsQuery=this.value;render()"></div>';
  if (adminResultsStatus) html += '<p class="ro-status" role="status">' + esc(adminResultsStatus) + "</p>";
  html += '<h2 class="live-head"><i></i>Today, live</h2><div id="ro-live">' + liveHTML() + "</div>";
  if (adminResultsUnreached.length) {
    html += '<details class="ro-note"><summary>' + adminResultsUnreached.length + " could not be reached: not on Telegram</summary><ul>" + adminResultsUnreached.map(function (x) {
      return "<li>" + esc(x.name) + " (" + esc(x.cn) + ')</li>';
    }).join("") + "</ul></details>";
  }
  if (!adminResultsList) return html + (adminResultsLoading ? '<p class="ro-empty">Loading…</p>' : "") + "</div>";
  var q = adminResultsQuery.trim().toLowerCase();
  var rows = adminResultsList.filter(function (r) {
    return !q || String(r.Name || "").toLowerCase().indexOf(q) !== -1 || String(r.CandidateNumber).indexOf(q) !== -1;
  }).slice().sort(function (a, b) { return (Date.parse(b.Timestamp) || 0) - (Date.parse(a.Timestamp) || 0); });
  if (!rows.length) return html + '<p class="ro-empty">' + (q ? "No result matches." : "No results yet.") + "</p></div>";
  html += '<div class="ro-scroll"><table class="ro-table"><thead><tr><th>Number</th><th>Name</th><th>L</th><th>R</th><th>W</th><th>S</th><th>Overall</th><th>Date</th><th></th></tr></thead><tbody>';
  rows.forEach(function (r) {
    var cn = String(r.CandidateNumber || "").replace(/\D/g, ""), d = Date.parse(r.Timestamp);
    html += "<tr><td>" + esc(cn) + "</td><td><strong>" + esc(r.Name) + "</strong></td>" +
      ["Listening", "Reading", "Writing", "Speaking", "Overall"].map(function (k) { return "<td>" + (k === "Overall" ? "<strong>" : "") + esc(r[k] || r[k + "BandScore"] || "-") + (k === "Overall" ? "</strong>" : "") + "</td>"; }).join("") +
      "<td>" + esc(isFinite(d) ? new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "-") + "</td>" +
      '<td class="ro-cell"><button class="ro-btn" onclick="adminResultAct(\'' + cn + '\',\'send-result\')">Send</button><button class="ro-btn" onclick="adminResultAct(\'' + cn + '\',\'results-link\')">Copy link</button></td></tr>';
  });
  return html + "</tbody></table></div></div>";
}

// ============================================================
// BOT: reminder buttons, who gets a broadcast, connection
// ============================================================
async function adminSendReminders(preview) {
  if (!preview && !confirm("Send the reminder to every confirmed candidate on Telegram now?")) return;
  var el = document.getElementById("bot-schedules-status");
  el.className = "admin-status";
  el.textContent = "Sending…";
  try {
    var d = await adminApi("reminders", { preview: preview });
    el.className = "admin-status ok";
    el.textContent = preview ? "A sample is in your Telegram." :
      d.sent + " sent" + (d.failed ? ", " + d.failed + " failed" : "") + (d.pending ? ", " + d.pending + " skipped (seat not confirmed)" : "") + (d.unlinked ? ", " + d.unlinked + " not on Telegram" : "") + ".";
  } catch (e) {
    el.className = "admin-status err";
    el.textContent = "Not sent: " + e.message;
  }
}

var broadcastCount = null;
function broadcastAudienceHTML() {
  var now = JSON.stringify(adminBotBroadcastAudience);
  var options = [["all_linked", "Everyone who has opened the bot"], [{ status: "confirmed" }, "Confirmed for the next test"], [{ status: "pending" }, "Seat not confirmed yet"],
    [{ status: "silent" }, "Have not said they will come"]].concat(SLOTS.map(function (s) { return [{ sessionLabel: s.label }, "Session " + s.label]; }));
  return '<div class="ro-tools"><label class="ro-lab">Who receives it<select class="admin-input" onchange="broadcastPick(this.value)">' + options.map(function (o) {
    var v = JSON.stringify(o[0]);
    return '<option value="' + esc(v) + '"' + (v === now ? " selected" : "") + ">" + esc(o[1]) + "</option>";
  }).join("") + '</select></label><span class="ro-lab">' + (broadcastCount === null ? "" : broadcastCount + (broadcastCount === 1 ? " chat" : " chats")) + "</span></div>";
}
async function broadcastPick(v) {
  if (v !== undefined) adminBotBroadcastAudience = JSON.parse(v);
  broadcastCount = null;
  var asked = JSON.stringify(adminBotBroadcastAudience);
  try {
    var d = await adminApi("broadcast-preview-count?audience=" + encodeURIComponent(asked));
    if (asked === JSON.stringify(adminBotBroadcastAudience)) broadcastCount = d.count;
  } catch (e) {}
  render();
}

var botHealth = null;
var botHealthNote = "";
async function adminLoadBotHealth() {
  botHealth = null;
  render();
  try { botHealth = await adminApi("bot-health"); } catch (e) { botHealth = { error: e.message }; }
  render();
}
async function adminBotSetup() {
  botHealthNote = "Connecting…";
  render();
  try {
    await adminApi("bot-setup", {});
    botHealthNote = "The bot is connected to this site.";
  } catch (e) { botHealthNote = "Not finished: " + e.message; }
  await adminLoadBotHealth();
}
async function adminSaveBotAdmins() {
  var ids = document.getElementById("bot-admins").value.split(/[\s,;]+/).filter(Boolean);
  if (ids.some(function (x) { return !/^\d{5,15}$/.test(x); })) return showToast("Telegram IDs are numbers, for example 123456789", "error");
  try {
    await adminApi("bot-admins", { ids: ids, notify: document.getElementById("bot-notify").checked, copies: document.getElementById("bot-copies").checked });
    showToast("Saved", "success");
    await adminLoadBotHealth();
  } catch (e) { showToast(e.message, "error"); }
}
function renderBotHealth() {
  if (!botHealth) return '<p class="ro-empty">Checking…</p>';
  if (botHealth.error) return '<div class="err-banner">' + esc(botHealth.error) + '</div><button class="ro-btn" onclick="adminLoadBotHealth()">Check again</button>';
  var h = botHealth;
  var here = h.webhook === location.origin + "/bot";
  var line = function (label, value, bad) { return "<div><dt>" + label + '</dt><dd class="' + (bad ? "bad" : "") + '">' + esc(value) + "</dd></div>"; };
  return '<dl class="ro-dl">' +
    line("Bot", h.ok ? "@" + h.username + " answers" : "Telegram does not accept the bot token", !h.ok) +
    line("Messages arrive here", here ? "Yes" : h.webhook ? "No, they go to another address" : "No, not connected", !here) +
    line("Signed by Telegram", h.setup && h.setup.hook ? "Yes" : "Not yet, press Set up below", !(h.setup && h.setup.hook)) +
    line("Waiting messages", h.waiting, h.waiting > 20) +
    line("Last delivery problem", h.lastError || "None", false) +
    line("Last bot error", h.botError ? String(h.botError.error || "").slice(0, 160) + " (" + String(h.botError.at || "").slice(0, 16).replace("T", " ") + ")" : "None", !!h.botError) +
    line("Last hourly task error", h.cronError || "None", !!h.cronError) + "</dl>" +
    '<div class="ro-tools"><button class="ro-btn strong" onclick="adminBotSetup()">Set up or repair the bot</button><button class="ro-btn" onclick="adminLoadBotHealth()">Check again</button></div>' +
    (botHealthNote ? '<p class="ro-status" role="status">' + esc(botHealthNote) + "</p>" : "") +
    '<h3 class="ro-h">Bot admins</h3><p class="ro-note">Admins get candidates\' questions, cancellations and the /admin menu in the bot. A colleague finds their Telegram ID by sending /admin to the bot.</p>' +
    '<label class="ro-lab" for="bot-admins">Extra admin IDs, separated by commas</label><input id="bot-admins" class="admin-input" inputmode="numeric" value="' + esc((h.adminIds || []).join(", ")) + '">' +
    '<label class="ro-check"><input id="bot-copies" type="checkbox"' + (h.copies ? " checked" : "") + "> Send admins a copy of every message candidates get</label>" +
    '<label class="ro-check"><input id="bot-notify" type="checkbox"' + (h.notifyRegistrations ? " checked" : "") + "> Tell admins about every registration made in Telegram</label>" +
    '<button class="ro-btn strong" onclick="adminSaveBotAdmins()">Save</button>';
}
