// Admin console: who has an account and who of them is a teacher, and what a new timetable
// does to seats that are already taken. Loaded before app.js; uses its helpers when called.

// ============================================================
// ACCOUNTS AND TEACHERS
// ============================================================
var accountsList = null, accountsError = "", accountsQuery = "", accountsOnly = "all", accountsBusy = {};

async function adminLoadAccounts() {
  accountsError = "";
  try { accountsList = (await adminApi("accounts")).people; } catch (e) { accountsError = "The accounts could not be loaded: " + e.message; }
  render();
}
function accountName(p) { return p.name || (p.username ? "@" + p.username : "No name"); }
function accountsShown() {
  var q = accountsQuery.trim().toLowerCase().replace(/^@/, ""), digits = q.replace(/\D/g, "").replace(/^998(?=\d)/, "");
  return (accountsList || []).filter(function (p) {
    if (accountsOnly === "teachers" && !p.teacher) return false;
    return !q || [p.name, p.username].concat(p.names).join(" ").toLowerCase().indexOf(q) !== -1 || (digits.length > 2 && p.phone.replace(/\D/g, "").indexOf(digits) !== -1);
  }).sort(function (a, b) { return (b.teacher ? 1 : 0) - (a.teacher ? 1 : 0) || b.created - a.created; });
}
async function accountTeacher(id) {
  var p = accountsList.filter(function (x) { return x.id === id; })[0];
  if (!p || accountsBusy[id]) return;
  var on = !p.teacher;
  accountsBusy[id] = true; p.teacher = on; render();
  try {
    var r = await adminApi("teacher", { id: id, on: on });
    showToast(on ? accountName(p) + " is a teacher now" + (r.told ? " and got the link to the marking page in Telegram" : ". The bot could not write to them: send them " + location.host + "/teacher") : accountName(p) + " can't mark tests any more", "success");
  } catch (e) { p.teacher = !on; showToast("Not changed: " + e.message, "error"); }
  delete accountsBusy[id];
  render();
}
function renderAccountsHTML() {
  var html = '<div class="admin-panel" style="max-width:none"><div class="admin-title">Accounts and teachers</div>' +
    '<p class="ro-note">Everybody who signed in with Telegram. Switch on “Teacher” and the person gets a marking page, where they type Writing and Speaking bands. <a href="/teacher">Open the marking page</a></p>';
  if (accountsError) html += '<div class="err-banner">' + esc(accountsError) + "</div>";
  if (!accountsList) return html + (accountsError ? '<button class="ro-btn" onclick="adminLoadAccounts()">Try again</button>' : '<div class="skeleton-row"><div class="skeleton-bar sk-name"></div></div><div class="skeleton-row"><div class="skeleton-bar sk-name"></div></div>') + "</div>";
  var teachers = accountsList.filter(function (p) { return p.teacher; }).length, list = accountsShown();
  html += '<div class="ro-tools"><input id="accounts-q" class="student-search" type="search" aria-label="Search the accounts" placeholder="Name, @username or phone" value="' + esc(accountsQuery) + '" oninput="accountsQuery=this.value;render()">' +
    '<button class="ro-btn" onclick="adminLoadAccounts()">Refresh</button></div>' +
    '<div class="ro-filters" role="group" aria-label="Filter">' + [["all", "All accounts", accountsList.length], ["teachers", "Teachers", teachers]].map(function (f) {
      return '<button aria-pressed="' + (accountsOnly === f[0]) + '" onclick="accountsOnly=\'' + f[0] + "';render()\">" + f[1] + " <b>" + f[2] + "</b></button>";
    }).join("") + "</div>";
  if (!list.length) return html + '<p class="ro-empty">' + (accountsQuery ? "Nobody matches. The person has to sign in on this site once, then they appear here." : accountsOnly === "teachers" ? "No teachers yet. Choose All accounts and switch somebody on." : "Nobody has signed in yet.") + "</p></div>";
  html += '<ul class="ro-list acc-list">' + list.slice(0, 300).map(function (p) {
    var who = accountName(p), others = p.names.filter(function (n) { return n.toLowerCase() !== who.toLowerCase(); });
    return '<li class="ro" data-key="' + p.id + '"><div class="ac-who"><strong>' + esc(who) + "</strong><span>" + esc([p.username && p.name ? "@" + p.username : "", p.phone].filter(Boolean).join(", ") || "Phone not confirmed") + "</span></div>" +
      '<div class="ac-what">' + (p.seat ? "Registered for " + esc(p.seat) : "No seat now") + (others.length ? "<span>Candidate: " + esc(others.join(", ")) + "</span>" : "") + "</div>" +
      '<button type="button" class="switch" role="switch" aria-checked="' + p.teacher + '" aria-label="Teacher: ' + esc(who) + '"' + (accountsBusy[p.id] ? " disabled" : "") + ' onclick="accountTeacher(' + p.id + ')"><span>Teacher</span><i></i></button></li>';
  }).join("") + "</ul>";
  return html + (list.length > 300 ? '<p class="ro-note">The first 300 are shown. Search for a name to find the others.</p>' : "") + "</div>";
}

// ============================================================
// SEATS WHOSE TIME IS GONE
// ============================================================
// ask: what saving the draft would do; now: seats that already have a time that does not exist;
// done: what the last save did.
var seatPlan = { ask: null, now: null, done: null, busy: false };

function seatChange(m) {
  var out = [];
  if (m.to && m.from.session !== m.to.session) out.push("Test " + m.from.session + " → <b>" + m.to.session + "</b>");
  if (m.to && m.from.speak !== m.to.speak) out.push(m.to.speak ? "Speaking " + (m.from.speak ? m.from.speak + " → " : "") + "<b>" + m.to.speak + "</b>" : "No speaking any more");
  if (!m.to) out.push("Test " + m.from.session + (m.from.speak ? ", speaking " + m.from.speak : ""));
  return out.join(", ");
}
function seatList(list, untold) {
  return '<ul class="seat-moves">' + list.map(function (m) {
    return '<li data-key="' + esc(m.cn) + '"><strong>' + esc(m.name || "No. " + m.cn) + "</strong><span>" + seatChange(m) + "</span>" +
      (untold && untold.indexOf(m.cn) !== -1 ? '<button type="button" class="ro-btn" onclick="adminFindPerson(\'' + esc(m.cn) + "',true)\">Not told, show the phone</button>" : "") + "</li>";
  }).join("") + "</ul>";
}
// What nobody could be found a place for. told: the bot has written to them already.
function seatStuck(list, told, untold) {
  var part = function (l, head, what) { return l.length ? '<p class="seat-warn"><b>' + head + " for " + (l.length === 1 ? "one person" : l.length + " people") + ".</b> " + what + "</p>" + seatList(l, untold) : ""; };
  var say = told ? "The bot apologises to them, and they get the next free one by themselves. " : "They get an apology in Telegram, and the next free one by themselves. ";
  return part(list.filter(function (m) { return m.why === "session"; }), "No seat left", say + "To help them now, add seats to a session.") +
    part(list.filter(function (m) { return m.why !== "session" && (!m.crowd || m.to); }), "No free speaking time", say + "To help them now, let speaking end later or add a teacher.") +
    part(list.filter(function (m) { return m.why !== "session" && m.crowd && !m.to; }), "No other speaking time", "They keep their time, though it has more people than teachers.");
}
function seatSorry(p) { return p.stuck.some(function (m) { return m.why === "session" || !m.crowd || m.to; }); }
function seatCrowd(p) { return p.moves.concat(p.stuck).some(function (m) { return m.crowd; }); }
function seatPeople(n) { return n === 1 ? "1 person" : n + " people"; }
function seatPlanHTML() {
  var p = seatPlan.ask, html = "";
  if (p) {
    return '<section class="seat-plan" id="seat-plan" tabindex="-1"><h2>' + (p.moves.length ? seatPeople(p.moves.length) + (p.moves.length === 1 ? " needs" : " need") + " another time" : "Some seats don't fit any more") + "</h2>" +
      (p.moves.length ? "<p>" + (seatCrowd(p) ? "There will be fewer teachers. Whoever registered first keeps the time, the others" : "They") + " move to the nearest free time and get a message in Telegram, with a button to choose another.</p>" + seatList(p.moves) : "") + seatStuck(p.stuck, false) +
      '<div class="ro-tools"><button type="button" class="ro-btn strong" onclick="adminSaveSessions(true)"' + (seatPlan.busy ? " disabled" : "") + ">" + (seatPlan.busy ? "Saving…" : p.moves.length || seatSorry(p) ? "Save and tell them" : "Save anyway") + '</button><button type="button" class="ro-btn" onclick="seatPlan.ask=null;render()">Go back</button></div></section>';
  }
  var d = seatPlan.done, n = seatPlan.now;
  if (d && (d.moves.length || d.stuck.length)) {
    var bad = d.failed.filter(function (cn) { return d.moves.some(function (m) { return m.cn === cn; }); }).length;
    html += '<section class="seat-plan" id="seat-plan" tabindex="-1" role="status"><h2>' + (d.moves.length ? seatPeople(d.moves.length) + (d.moves.length === 1 ? " was" : " were") + " moved" : "Nobody was moved") + "</h2>" +
      (d.moves.length ? "<p>" + (d.left ? "Telling them now, " + d.left + " to go…" : bad ? seatPeople(d.moves.length - bad) + " got a message in Telegram. " + seatPeople(bad) + " could not be reached there: please call them." : "Everybody got a message in Telegram.") + "</p>" + seatList(d.moves, d.failed) : "") + seatStuck(d.stuck, true, d.failed) +
      '<button type="button" class="ro-btn" onclick="seatPlan.done=null;render()">Close</button></section>';
  } else if (n && (n.moves.length || n.stuck.length)) {
    html += '<section class="seat-plan"><h2>' + seatPeople(n.moves.length + n.stuck.length) + (n.moves.length + n.stuck.length === 1 ? " needs" : " need") + " another time</h2>" +
      (n.moves.length ? "<p>" + (seatCrowd(n) ? "More people share a time than there are teachers. Move the ones who registered later" : "Their time is not in the timetable any more. Move them") + " to the nearest free time; they get a message in Telegram.</p>" + seatList(n.moves) : "") + seatStuck(n.stuck, true) +
      (n.moves.length ? '<button type="button" class="ro-btn strong" onclick="seatFix()"' + (seatPlan.busy ? " disabled" : "") + ">" + (seatPlan.busy ? "Moving…" : "Move and tell them") + "</button>" : "") + "</section>";
  }
  return html;
}
async function seatLook() {
  if (registrationMode === "regular") return;
  try { seatPlan.now = await adminApi("seatcheck", { Settings: {} }); } catch (e) { return; }
  if (adminActiveTab === "sessions" || adminActiveTab === "home") render();
}
// After a save: the rest of the messages, twenty at a time, and the lists that changed.
async function seatDone(seats) {
  seatPlan.ask = seatPlan.now = null;
  seatPlan.done = seats && Array.isArray(seats.moves) ? Object.assign({ failed: [] }, seats) : null;
  render();
  if (seats && seats.failed === true) { showToast("Saved, but nobody was moved yet. Press “Move and tell them”.", "error"); seatLook(); }
  var el = document.getElementById("seat-plan"); if (el) { el.scrollIntoView({ block: "center" }); el.focus({ preventScroll: true }); }
  while (seatPlan.done && seatPlan.done.left > 0) {
    try {
      var r = await adminApi("seatnotices", {});
      seatPlan.done.failed = seatPlan.done.failed.concat(r.failed); seatPlan.done.left = r.left;
      if (!r.told.length && !r.failed.length) break;
    } catch (e) { break; } // the hourly run sends the rest
    render();
  }
  adminLoadStudents(true, true);
}
async function seatFix() {
  if (seatPlan.busy) return;
  seatPlan.busy = true; render();
  try { var r = await adminApi("seatfix", {}); seatPlan.busy = false; await seatDone(r); }
  catch (e) { seatPlan.busy = false; showToast("Nobody was moved: " + e.message, "error"); render(); }
}
