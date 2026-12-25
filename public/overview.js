// Admin console: the frame around every section, the first page ("Today") and the search.
// Loaded before app.js; uses its helpers when called.

var ADMIN_NAV = [
  ["", [["home", "Today"]]],
  ["People", [["students", "Registrations"], ["results", "Results"], ["candidates", "Test history"], ["accounts", "Accounts and teachers"]]],
  ["Test day", [["deadline", "Dates"], ["sessions", "Sessions"], ["mode", "Registration type"]]],
  ["Site", [["bot", "Telegram bot"], ["backups", "Backups"]]],
];

function renderAdminChrome(panelHtml) {
  var count = { students: adminStudents ? adminStudents.length : 0, home: adminStudents ? adminNeeds().length : 0 };
  return '<div class="admin-page"><aside class="admin-side"><div class="admin-side-top"><span class="mark">Mock Test admin</span>' +
    '<div class="find"><input id="admin-find" type="search" autocomplete="off" placeholder="Find a person or a page" aria-label="Find a person or a page" value="' + esc(adminFindText) +
    '" oninput="adminFindText=this.value;render()" onfocus="adminFindStart()" onkeydown="adminFindKey(event)"><kbd>Ctrl K</kbd>' + adminFindHTML() + "</div></div>" +
    '<nav class="admin-nav" aria-label="Admin sections">' + ADMIN_NAV.map(function (g) {
      return "<div>" + (g[0] ? "<h2>" + g[0] + "</h2>" : "") + g[1].map(function (t) {
        var name = t[0] === "sessions" && registrationMode === "regular" ? "Event" : t[1];
        return '<button type="button" onclick="adminSwitchTab(\'' + t[0] + '\')"' + (adminActiveTab === t[0] ? ' aria-current="page"' : "") + ">" + name +
          (count[t[0]] ? ' <span class="admin-tab-badge">' + count[t[0]] + "</span>" : "") + "</button>";
      }).join("") + "</div>";
    }).join("") + "</nav>" +
    '<div class="admin-side-foot"><button type="button" onclick="closeAdmin()">Registration page</button>' +
    '<button type="button" onclick="document.getElementById(\'theme-toggle-btn\').click()">Light or dark</button>' +
    '<button type="button" onclick="adminLogout()">Log out</button></div></aside>' +
    '<div class="admin-content">' + panelHtml + "</div></div>";
}

// ---------- search: people, pages and things to do ----------
var adminFindText = "";
var ADMIN_ACTIONS = [
  ["Copy the registration link", "adminCopy('https://t.me/ajmockbot', 'Bot link copied. It works on mobile data too')"],
  ["Copy the website address", "adminCopy(location.origin, 'Website address copied')"],
  ["Download the list of candidates", "adminFindGo('students');rosterDownload()"],
  ["Copy all phone numbers", "roster.filter='all';adminStudentFilter='';rosterCopyPhones()"],
  ["Write to everyone in Telegram", "adminBotSubtab='broadcast';adminFindGo('bot')"],
  ["Payment reminder", "adminBotSubtab='reminders';adminFindGo('bot')"],
  ["Is the bot connected?", "adminBotSubtab='health';adminFindGo('bot')"],
  ["Make a backup now", "adminFindGo('backups');backupsMake()"],
  ["Mark Writing and Speaking", "location.href='/teacher'"],
  ["Make somebody a teacher", "adminFindGo('accounts')"],
  ["Results page", "location.href='/results'"],
];
function adminFindStart() {
  if (!adminStudents) adminLoadStudents();
  if (!adminCandidates && !adminCandidatesLoading) adminLoadCandidates();
}
function adminFindList() {
  var q = adminFindText.trim().toLowerCase(), digits = q.replace(/\D/g, "").replace(/^998(?=\d)/, ""), out = [], seen = {};
  if (!q) return out;
  var hit = function (name, cn, phone) {
    return String(name).toLowerCase().indexOf(q) !== -1 || (digits.length > 1 && (String(cn).indexOf(digits) !== -1 || String(phone).replace(/\D/g, "").indexOf(digits) !== -1));
  };
  (adminStudents || []).forEach(function (r) {
    if (!hit(r.name, r.cn, r.phone)) return;
    seen[r.cn] = 1;
    out.push([r.name || "No name", "No. " + r.cn + ", registered for " + r.session, "adminFindPerson('" + r.cn + "',true)"]);
  });
  ((adminCandidates && adminCandidates.people) || []).forEach(function (p) {
    var cn = String(p.cn || (p.numbers && p.numbers[0]) || (p.cns && p.cns[0]) || "").replace(/\D/g, "");
    if (!cn || seen[cn] || !hit(p.name || "", cn, p.phone || "")) return;
    seen[cn] = 1;
    out.push([p.name || "No name", "No. " + cn + ", took a test before", "adminFindPerson('" + cn + "',false)"]);
  });
  (homeResults || []).forEach(function (r) {
    if (seen[r.cn] || !hit(r.name || "", r.cn, "")) return;
    seen[r.cn] = 1;
    out.push([r.name || "No name", "No. " + r.cn + ", took " + r.test, "adminFindPerson('" + r.cn + "',false)"]);
  });
  out = out.slice(0, 6);
  ADMIN_NAV.forEach(function (g) { g[1].forEach(function (t) { if (t[1].toLowerCase().indexOf(q) !== -1) out.push([t[1], "Page", "adminFindGo('" + t[0] + "')"]); }); });
  ADMIN_ACTIONS.forEach(function (a) { if (a[0].toLowerCase().indexOf(q) !== -1) out.push([a[0], "Action", a[1]]); });
  return out.slice(0, 9);
}
function adminFindHTML() {
  if (!adminFindText.trim()) return "";
  var list = adminFindList();
  return '<ul class="find-list">' + (list.length ? list.map(function (x) {
    return '<li><button type="button" onclick="adminFindText=\'\';' + esc(x[2]) + '"><strong>' + esc(x[0]) + "</strong><span>" + esc(x[1]) + "</span></button></li>";
  }).join("") : '<li class="find-none">' + (adminStudentsLoading || adminCandidatesLoading ? "Looking…" : "Nothing found") + "</li>") + "</ul>";
}
function adminFindGo(tab) { adminFindText = ""; adminSwitchTab(tab); }
function adminFindPerson(cn, registered) {
  adminFindText = "";
  if (registered) { roster.filter = "all"; adminStudentFilter = cn; roster.open = cn; roster.link = ""; adminSwitchTab("students"); }
  else { adminCandidatesFilter = cn; adminSwitchTab("candidates"); }
}
function adminFindKey(e) {
  if (e.key === "Escape") { e.target.value = adminFindText = ""; e.target.blur(); render(); }
  if (e.key !== "Enter" && e.key !== "ArrowDown") return;
  var first = document.querySelector(".find-list button");
  if (!first) return;
  e.preventDefault();
  if (e.key === "Enter") first.click(); else first.focus();
}
document.addEventListener("keydown", function (e) {
  if (typeof step === "undefined" || step !== 99 || !adminAuthenticated) return;
  var el = document.activeElement;
  if ((e.ctrlKey || e.metaKey) && e.code === "KeyK") {
    e.preventDefault();
    var f = document.getElementById("admin-find");
    if (f) { f.focus(); f.select(); }
  } else if (/^Arrow(Up|Down)$/.test(e.key) && el && el.closest && el.closest(".find-list")) {
    e.preventDefault();
    var li = el.closest("li")[e.key === "ArrowDown" ? "nextElementSibling" : "previousElementSibling"];
    if (li) li.firstElementChild.focus(); else if (e.key === "ArrowUp") document.getElementById("admin-find").focus();
  }
});

// ---------- the first page ----------
var homeResults = null;
async function adminHomeTick() {
  if (step !== 99 || !adminAuthenticated || document.hidden) return;
  if (adminActiveTab !== "home" && adminActiveTab !== "students") return;
  var jobs = [];
  if (!roster.open && !roster.busy) jobs.push(adminLoadStudents(true, true));
  if (adminActiveTab === "home") jobs.push(seatLook());
  if (adminActiveTab === "home") jobs.push(adminApi("results").then(function (d) { homeResults = d.results; render(); }), followSeats(true).then(render));
  await Promise.all(jobs.map(function (p) { return p.catch(function () {}); }));
}
setInterval(adminHomeTick, 15000);

function adminShow(filter) { roster.filter = filter; adminStudentFilter = ""; roster.open = ""; adminSwitchTab("students"); }
function adminCopyFiltered(filter) {
  var was = [roster.filter, adminStudentFilter];
  roster.filter = filter; adminStudentFilter = "";
  rosterCopyPhones();
  roster.filter = was[0]; adminStudentFilter = was[1];
}

// What a person has to do now, most urgent first: [text, why, button, action].
function adminNeeds() {
  var out = [], days = daysToTest(), n = function (id) { return (adminStudents || []).filter(ROSTER_FILTERS.filter(function (f) { return f[0] === id; })[0][2]).length; };
  var many = function (k, one, more) { return k === 1 ? "1 " + one : k + " " + more; };
  if (!testDate) out.push(["The test date is not set", "Reminders cannot go out without it.", "Set the date", "adminSwitchTab('deadline')"]);
  else if (days < 0) out.push(["The last test is over", "Set the date of the next one to open registration for it.", "Set the date", "adminSwitchTab('deadline')"]);
  if (botHealth && (botHealth.error || botHealth.ok === false)) out.push(["The bot does not answer", "Nobody can confirm a seat until it does.", "Check the bot", "adminBotSubtab='health';adminSwitchTab('bot')"]);
  var held = n("held"), phone = n("phone"), none = n("notg"), silent = n("silent");
  if (held) out.push([many(held, "seat is held but not confirmed", "seats are held but not confirmed"), "They become free again after " + roster.holdMinutes + " minutes.", "Show them", "adminShow('held')"]);
  if (phone) out.push([many(phone, "phone number looks wrong", "phone numbers look wrong"), "Check them while you can still reach the person.", "Show them", "adminShow('phone')"]);
  if (none) out.push([many(none, "person is not on Telegram", "people are not on Telegram"), "Reminders and results do not reach them. Call them.", "Copy phones", "adminCopyFiltered('notg')"]);
  if (silent && days !== null && days >= 0 && days <= 3) out.push([many(silent, "person has not said they will come", "people have not said they will come"), "The test is " + daysText() + ".", "Show them", "adminShow('silent')"]);
  var unmarked = (homeResults || []).filter(function (r) { return r.state === "in" && r.writing === "-" && r.stages && r.stages.done && Date.now() - Date.parse(r.at) < 14 * 864e5; }).length;
  if (unmarked) out.push([many(unmarked, "test waits for a Writing mark", "tests wait for a Writing mark"), "Type the bands on the marking page, or in the Google Sheet.", "Open marking", "location.href='/teacher'"]);
  var gone = seatPlan.now ? seatPlan.now.moves.length + seatPlan.now.stuck.length : 0;
  if (gone) out.unshift([many(gone, "person has a time that does not exist", "people have a time that does not exist"), "The timetable was changed after they registered.", "Show them", "adminSwitchTab('sessions')"]);
  return out;
}

function renderHomeHTML() {
  var days = daysToTest(), html = '<div class="admin-panel home"><header class="home-head"><h1>' +
    (testDate && days >= 0 ? esc(dayDate()) + (daysText() ? " <span>" + daysText() + "</span>" : "") : "No test planned yet") + "</h1><p>" +
    (deadline ? (isRegistrationClosed() ? "Registration closed " : "Registration is open until ") + esc(formatDeadline(deadline)) : "Registration is open, without an end date") + "</p></header>";
  if (adminStudentsError) html += '<div class="err-banner">' + esc(adminStudentsError) + "</div>";
  var taking = (homeResults || []).filter(function (r) { return r.state === "taking"; });
  var free = 0, all = 0;
  SLOTS.forEach(function (s) { var max = getMaxSeats(s.id); all += max; free += seats[s.id] !== undefined ? Number(seats[s.id]) : max; });
  var fact = function (n, t, go) { return '<button type="button" class="home-fact" onclick="' + go + '"><b>' + n + "</b><span>" + t + "</span></button>"; };
  html += '<div class="home-facts">' + fact(adminStudents ? adminStudents.length : "…", "registered", "adminShow('all')") +
    (registrationMode === "regular" ? "" : fact(free, "seats free of " + all, "adminSwitchTab('sessions')")) +
    fact(homeResults ? taking.length : "…", "taking a test now", "location.href='/results'") + "</div>";

  var needs = adminStudents ? adminNeeds() : null;
  html += '<section><h2>Needs you</h2>' + (!needs ? '<div class="skeleton-row"><div class="skeleton-bar sk-name" style="width:50%"></div></div>' : needs.length
    ? '<ul class="needs">' + needs.map(function (x) {
      return '<li data-key="' + esc(x[2] + x[3]) + '"><div><strong>' + esc(x[0]) + "</strong><span>" + esc(x[1]) + '</span></div><button type="button" class="ro-btn" onclick="' + esc(x[3]) + '">' + esc(x[2]) + "</button></li>";
    }).join("") + "</ul>" : '<p class="needs-none">Nothing. Everything is in order.</p>') + "</section>";

  if (registrationMode !== "regular") {
    html += '<section><h2>Seats</h2><ul class="fill">' + SLOTS.map(function (s) {
      var max = getMaxSeats(s.id), rem = seats[s.id] !== undefined ? Number(seats[s.id]) : max, dots = "";
      for (var i = 0; i < Math.min(max, 60); i++) dots += '<i class="' + (i < max - rem ? "taken" : "") + '"></i>';
      return '<li data-key="' + esc(s.id) + '"><strong>' + esc(s.label) + '</strong><div class="seats" aria-hidden="true">' + dots + "</div><span>" + (max - rem) + " of " + max + "</span></li>";
    }).join("") + "</ul></section>";
  }
  if (taking.length) {
    html += '<section><h2>Taking a test now</h2><ul class="now-list">' + taking.slice(0, 12).map(function (r) {
      var on = r.stages.reading ? "Writing" : r.stages.listening ? "Reading" : "Listening";
      return '<li data-key="' + esc(r.cn + r.testId) + '"><strong>' + esc(r.name || "No. " + r.cn) + "</strong><span>" + esc(r.test) + ", on " + on + "</span></li>";
    }).join("") + "</ul></section>";
  }
  return html + '<section><h2>Often needed</h2><div class="home-acts">' +
    '<button type="button" class="ro-btn" onclick="adminCopy(\'https://t.me/ajmockbot\', \'Bot link copied. It works on mobile data too\')">Copy the registration link</button>' +
    '<button type="button" class="ro-btn" onclick="rosterDownload()"' + (adminStudents && adminStudents.length ? "" : " disabled") + ">Download the list</button>" +
    '<button type="button" class="ro-btn" onclick="adminBotSubtab=\'broadcast\';adminSwitchTab(\'bot\')">Write to everyone</button>' +
    '<button type="button" class="ro-btn" onclick="adminSwitchTab(\'results\')">Send results</button></div></section></div>';
}

// ---------- dates: the usual choices in one press ----------
function adminDatePresets() {
  var out = [], d = new Date();
  d.setHours(12, 0, 0, 0);
  for (var i = 1; out.length < 4 && i < 22; i++) {
    d.setDate(d.getDate() + 1);
    if (d.getDay() === 6 || d.getDay() === 0) out.push([toLocalDateString(d), d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })]);
  }
  return out;
}
function adminPickDate(v) {
  var p = v.split("-"), eve = new Date(+p[0], +p[1] - 1, +p[2] - 1, 20, 0);
  document.getElementById("admin-testdate-input").value = v;
  document.getElementById("admin-deadline-input").value = toLocalDatetimeString(eve);
  var el = document.getElementById("admin-save-status");
  el.className = "admin-status";
  el.textContent = "Registration would close the evening before, at 20:00. Press Save to keep this.";
}
function renderDatesHTML() {
  var errors = [deadlineLoadError, sessionConfigError].filter(Boolean).join(" | ");
  return '<div class="admin-panel"><div class="admin-title">Dates</div>' + (errors ? '<div class="err-banner">' + esc(errors) + "</div>" : "") +
    '<div class="presets"><span>Next test on</span>' + adminDatePresets().map(function (d) {
      return '<button type="button" class="ro-btn" onclick="adminPickDate(\'' + d[0] + "')\">" + d[1] + "</button>";
    }).join("") + "</div>" +
    '<div class="form-rows">' +
    '<label>Test date<small>Reminders are counted from this day.</small><input id="admin-testdate-input" class="admin-input" type="date" value="' + (testDate ? toLocalDateString(testDate) : "") + '"></label>' +
    '<label>Registration closes<small>After this nobody can register, change or cancel.</small><input id="admin-deadline-input" class="admin-input" type="datetime-local" value="' + (deadline ? toLocalDatetimeString(deadline) : "") + '"></label>' +
    '<label>Clear the list after the test<small>In days. Results are always kept.</small><input id="admin-cleanup-days-input" class="admin-input" type="number" min="0" value="' + cleanupDelayDays + '"></label></div>' +
    '<div id="admin-save-status" class="admin-status" role="status"></div>' +
    '<div class="actions"><button class="btn-primary" onclick="adminSaveDates()">Save</button><button class="btn-danger" onclick="adminClearDates()">Clear both dates</button></div></div>';
}
