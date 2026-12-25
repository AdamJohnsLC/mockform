// Registration app inside Telegram. The server knows who is asking from
// Telegram's signed launch data, sent with every call.
(function () {
  "use strict";
  var BOT = "https://t.me/ajmockbot";
  var app = document.getElementById("app");
  var bar = document.getElementById("bar");
  var S = null; // answer of /api/tg/state
  var screen = "home"; // home | time | details | review
  var busy = false;
  var open = ""; // unfolded row on the home screen
  var draft = { cn: "", sessionId: "", speak: "", name: "", phone: "", school: "" };
  var problems = {};

  // ---- Telegram ----------------------------------------------------------
  // The launch data and theme are in the address, so the app does not have to
  // wait for Telegram's own script.
  var launch = new URLSearchParams(location.hash.slice(1));
  var initData = launch.get("tgWebAppData") || "";
  // Between here and the person's own page (/me, tg.js) the launch data travels in this tab.
  try {
    if (initData) sessionStorage.setItem("tg-data", initData); else initData = sessionStorage.getItem("tg-data") || "";
    if (!launch.get("tgWebAppThemeParams")) launch = new URLSearchParams(JSON.parse(sessionStorage.getItem("__telegram__initParams") || "{}"));
  } catch (e) {}
  function tg() { return window.Telegram && window.Telegram.WebApp; }
  function applyTheme(t) {
    var root = document.documentElement;
    if (!t) return;
    Object.keys(t).forEach(function (k) {
      if (/^#[0-9a-f]{6}$/i.test(t[k])) root.style.setProperty("--tg-theme-" + k.replace(/_/g, "-"), t[k]);
    });
    var bg = String(t.bg_color || "#ffffff");
    var light = parseInt(bg.slice(1, 3), 16) * 0.3 + parseInt(bg.slice(3, 5), 16) * 0.59 + parseInt(bg.slice(5, 7), 16) * 0.11;
    root.classList.toggle("dark", light < 128);
  }
  try { applyTheme(JSON.parse(launch.get("tgWebAppThemeParams"))); } catch (e) {}

  var ready = false;
  function onTelegram() {
    var w = tg();
    if (!w || ready) return;
    ready = true;
    if (!initData) initData = w.initData || "";
    try {
      w.ready();
      w.expand();
      applyTheme(w.themeParams);
      w.onEvent("themeChanged", function () { applyTheme(tg().themeParams); });
      if (w.isVersionAtLeast("6.1")) {
        w.setHeaderColor("secondary_bg_color");
        w.BackButton.onClick(goBack);
      }
    } catch (e) {}
    if (S) draw(true);
  }
  function has(version) { var w = tg(); return !!(w && initData && w.isVersionAtLeast && w.isVersionAtLeast(version)); }
  function buzz(kind) {
    if (!has("6.1")) return;
    var h = tg().HapticFeedback;
    if (kind === "pick") h.selectionChanged(); else h.notificationOccurred(kind);
  }

  // ---- helpers -----------------------------------------------------------
  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return "&#" + c.charCodeAt(0) + ";"; });
  }
  function min(t) { var p = String(t).split(":"); return Number(p[0]) * 60 + Number(p[1]); }
  function hhmm(m) { return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0"); }
  function sessionBy(key, value) { return S.sessions.filter(function (s) { return s[key] === value; })[0]; }
  function digits9(v) { return String(v || "").replace(/\D/g, "").replace(/^998(?=\d{9})/, "").slice(0, 9); }
  function prettyPhone(v) {
    var d = digits9(v);
    return [d.slice(0, 2), d.slice(2, 5), d.slice(5, 7), d.slice(7, 9)].filter(Boolean).join(" ");
  }
  var toastTimer;
  function toast(text) {
    var t = document.getElementById("toast");
    t.textContent = text;
    t.className = "show";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = ""; }, 3500);
  }

  function api(path, body) {
    return fetch("/api/tg/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Telegram-Init-Data": initData },
      body: JSON.stringify(body || {}),
    }).then(function (r) {
      return r.json().catch(function () { return { ok: false, error: "SERVER" }; });
    }, function () { return { ok: false, error: "OFFLINE" }; });
  }

  var MESSAGES = {
    OFFLINE: "No internet connection. Please try again.",
    SERVER: "The server did not answer. Please try again.",
    CLOSED: "Registration for this test has just closed.",
    SESSION_FULL: "This session has just filled up. Please choose another one.",
    SESSION_NOT_FOUND: "This session is no longer offered. Please choose another one.",
    SPEAKING_SLOT_FULL: "Somebody has just taken this speaking time. Please choose another one.",
    SPEAKING_NEEDED: "Please choose a speaking time.",
    SPEAKING_OVERLAPS_MAIN: "This speaking time falls into your main test. Please choose another one.",
    ALREADY_YOURS: "This person is already registered in this chat.",
    TAKEN_BY_OTHER_CHAT: "This name and phone number are already registered. If it is you, share your Telegram number to see the registration here.",
    TOO_MANY: "One chat can hold four registrations. For more, please write to the test centre.",
    NOT_YOUR_NUMBER: "Telegram did not confirm this number. Please try again.",
    FOREIGN_NUMBER: "Your Telegram number is not a +998 number. Type your Uzbek number instead.",
    NOT_FOUND: "This registration no longer exists.",
    OPEN_IN_TELEGRAM: "Please close this window and open it again from the bot.",
  };
  function say(code) { return MESSAGES[code] || "Something went wrong. Please try again."; }

  // ---- pieces ------------------------------------------------------------
  // The test day drawn to scale: where the main test and the speaking test sit.
  function dayView(session, speak, plain) {
    if (!session) return "";
    var a = min(session.label), b = min(session.end), items = [{ from: a, to: b, main: true }];
    if (speak) items.push({ from: min(speak), to: min(speak) + session.sdur });
    items.sort(function (x, y) { return x.from - y.from; });
    var start = Math.min(8 * 60, items[0].from), end = Math.max(18 * 60, items[items.length - 1].to);
    var pos = function (i) { return "left:" + ((i.from - start) / (end - start) * 100).toFixed(2) + "%;width:max(8px," + ((i.to - i.from) / (end - start) * 100).toFixed(2) + "%)"; };
    return '<div class="day' + (plain ? " plain" : "") + '"><div class="day-track" aria-hidden="true">' +
      items.map(function (i) { return '<i class="' + (i.main ? "day-main" : "day-speak") + '" style="' + pos(i) + '"></i>'; }).join("") +
      "</div><ol>" + items.map(function (i) {
        return "<li" + (i.main ? "" : ' class="sp"') + "><b>" + hhmm(i.from) + "\u2013" + hhmm(i.to) + "</b><span>" + (i.main ? "Listening, Reading, Writing" : "Speaking") + "</span></li>";
      }).join("") + "</ol></div>";
  }

  function ticket(t) {
    var s = sessionBy("label", t.session);
    var acts = "";
    if (!t.confirmed) acts += '<button class="strong" data-do="confirm" data-cn="' + esc(t.cn) + '">Confirm my seat</button>';
    else if (!S.closed && !S.regular && t.noSeat !== "session") acts += '<button data-do="change" data-cn="' + esc(t.cn) + '">Change time</button>';
    acts += '<button data-do="ask-cancel" data-cn="' + esc(t.cn) + '">Cancel seat</button>';
    return '<article class="ticket"><div class="t-top"><div class="t-head"><span>IELTS mock test</span><span>' + esc(S.testDate) + "</span></div>" +
      '<div class="t-name">' + esc(t.name) + '</div><div class="t-cn">' + esc(t.cn) + '</div><div class="t-cnl">Candidate number</div>' +
      (t.confirmed ? "" : '<div class="t-wait">This seat is only held for you. Confirm it now or it goes to someone else.</div>') +
      (t.noSeat ? '<div class="t-wait">' + (t.noSeat === "session" ? "We are sorry: your session was cancelled and the others are full. If a seat becomes free, we give it to you and write to you." : "We are sorry: there is no free speaking time yet. If one becomes free, we give it to you and write to you.") + "</div>" : "") +
      '</div><div class="t-cut"></div><div class="t-low">' +
      (t.noSeat === "session" ? "" : s ? dayView(s, t.speak) : "<div>" + esc(S.regular && S.arrival ? "Arrive by " + S.arrival : t.session + (t.speak ? ", speaking " + t.speak : "")) + "</div>") +
      '<div class="t-acts">' + acts + "</div></div></article>";
  }

  function results() {
    if (!S.results.length) {
      if (S.phone) return "";
      return '<h2>Results</h2><div class="group"><button class="row" data-do="phone"><span class="grow">Find my earlier results<small>Share your Telegram number so nobody else can see them</small></span>' + CHEV + "</button></div>";
    }
    var many = {};
    S.results.forEach(function (r) { many[r.name] = 1; });
    var showName = Object.keys(many).length > 1;
    return '<h2>Results</h2><div class="group">' + S.results.map(function (r) {
      var d = new Date(r.date);
      var date = isNaN(d) ? "" : d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
      var cell = function (l, v) { return "<div><b>" + esc(v === "-" ? "\u2013" : v) + "</b>" + l + "</div>"; };
      return '<div class="result"><div class="res-head"><div><strong>' + esc(showName ? r.name : r.test) + "</strong><span>" + esc([showName ? r.test : "", date].filter(Boolean).join(", ")) + "</span></div>" +
        (r.overall !== "-" ? '<div class="band" aria-label="Overall band ' + esc(r.overall) + '">' + esc(r.overall) + "</div>" : "") + "</div>" +
        '<div class="skills">' + cell("Listening", r.listening) + cell("Reading", r.reading) + cell("Writing", r.writing) + cell("Speaking", r.speaking) + "</div>" +
        '<button class="link" data-do="document" data-cn="' + esc(r.candidateNumber) + '">Send the full report to my chat</button></div>';
    }).join("") + '<button class="row" data-do="stats"><span class="grow">Stats and progress<small>Every question type, and how your bands change</small></span>' + CHEV + "</button></div>";
  }

  var CHEV = '<svg class="chev" width="8" height="14" viewBox="0 0 8 14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M1 1l6 6-6 6"/></svg>';
  function fold(id, title, text) {
    var on = open === id;
    return '<button class="row" data-do="fold" data-id="' + id + '" aria-expanded="' + on + '"><span class="grow">' + title + "</span>" + CHEV + "</button>" +
      (on ? '<div class="fold">' + esc(text) + "</div>" : "");
  }

  // ---- screens -----------------------------------------------------------
  function home() {
    var n = S.mine.length;
    var when = S.days === null || S.days < 0 ? "" : S.days === 0 ? "Today" : S.days === 1 ? "Tomorrow" : "In " + S.days + " days";
    var html;
    if (n) {
      html = "<h1>" + (S.days === 0 ? "Your test is today" : when ? "Your test is " + when.charAt(0).toLowerCase() + when.slice(1) : "Your seat is booked") + "</h1>" + S.mine.map(ticket).join("");
      if (!S.closed && S.canAdd) html += '<button class="second" data-do="start">Register another person</button>';
    } else {
      html = "<h1>" + (S.closed ? "Registration is closed" : S.testDate ? "IELTS mock test on " + esc((S.weekday ? S.weekday + ", " : "") + S.testDate) : "IELTS mock test") + "</h1>" +
        '<p class="sub">' + (S.closed ? "The next date will be announced in the bot." : S.regular ? "Book your seat in under a minute." + (S.arrival ? " Arrival: " + esc(S.arrival) + "." : "")
          : "Choose a session and a speaking time. Your seat is confirmed straight away.") + "</p>";
      if (!S.closed && !S.regular && S.sessions.length) {
        html += '<h2>Sessions</h2><div class="group">' + S.sessions.map(function (s) {
          return '<div class="row"><span class="grow num">' + esc(s.label) + "\u2013" + esc(s.end) + "<small>" + (s.speaking ? "All four skills" : "No speaking test") + "</small></span><span class=\"num\">" +
            (s.left ? s.left + (s.left === 1 ? " seat left" : " seats left") : "Full") + "</span></div>";
        }).join("") + "</div>";
      }
    }
    html += results();
    html += '<h2>Before you come</h2><div class="group">' +
      (S.instructions ? fold("how", "Instructions", S.instructions) : "") +
      fold("rules", "Test day rules", S.rules) + fold("place", "Location", S.location) +
      (S.map ? '<a class="row" href="' + esc(S.map) + '" data-do="map" target="_blank" rel="noopener"><span class="grow">Open the map</span>' + CHEV + "</a>" : "") + "</div>";
    app.innerHTML = html;
    var free = S.regular || S.sessions.some(function (s) { return s.left > 0; });
    if (!n && !S.closed) action(free ? "Book my seat" : "All sessions are full", "start", !free);
    else action("");
  }

  function steps(i) {
    if (draft.cn) return "";
    var all = S.regular ? ["details", "review"] : ["time", "details", "review"];
    return '<div class="steps" role="img" aria-label="Step ' + (all.indexOf(screen) + 1) + " of " + all.length + '">' +
      all.map(function (x, k) { return "<i" + (k <= all.indexOf(screen) ? ' class="on"' : "") + "></i>"; }).join("") + "</div>";
  }

  // While someone changes their seat, the one they hold is marked as theirs, not counted as free.
  function held() { return draft.cn ? S.mine.filter(function (t) { return t.cn === draft.cn; })[0] : null; }

  function time() {
    var own = held();
    var html = steps() + "<h1>" + (own ? "Change the time" : "Choose your session") + "</h1>" +
      '<p class="sub">' + esc(own ? own.name + ", now " + own.session + (own.speak ? " with speaking at " + own.speak : "") : (S.weekday ? S.weekday + ", " : "") + S.testDate) + "</p>" +
      '<div class="pick" role="radiogroup" aria-label="Session">';
    S.sessions.forEach(function (s) {
      var left = s.left, yours = !!own && own.session === s.label;
      html += '<button class="sess' + (yours ? " yours" : "") + '" role="radio" aria-checked="' + (draft.sessionId === s.id) + '" data-do="session" data-id="' + esc(s.id) + '"' + (left || yours ? "" : " disabled") + ">" +
        "<strong>" + esc(s.label) + "\u2013" + esc(s.end) + '</strong><span class="left num' + (!yours && left && left <= 3 ? " few" : "") + '">' + (yours ? "Your session, " + (left ? left + " left" : "now full") : left ? left + (left === 1 ? " seat left" : " seats left") : "Full") + "</span>" +
        "<span class=\"what\">" + (s.speaking ? "Listening, Reading, Writing, Speaking" : "Listening, Reading, Writing") + "</span>" +
        '<div class="seatbar" aria-hidden="true"><i style="width:' + Math.round((s.seats - left) / s.seats * 100) + '%"></i></div></button>';
    });
    html += "</div>";
    var s = sessionBy("id", draft.sessionId);
    if (s && s.speaking) {
      var part = function (title, list) {
        if (!list.length) return "";
        return "<h2>" + title + '</h2><div class="slots" role="radiogroup" aria-label="' + title + '">' + list.map(function (x) {
          var left = x.left, yours = !!own && own.speak === x.t;
          return '<button role="radio" aria-checked="' + (draft.speak === x.t) + '" data-do="slot" data-id="' + x.t + '"' + (yours ? ' class="yours"' : left ? "" : ' disabled aria-label="' + x.t + ', taken"') + ">" + x.t + "<small>" + (yours ? "your time" : left ? left + " left" : "taken") + "</small></button>";
        }).join("") + "</div>";
      };
      html += '<div id="speaking">' + part("Speaking before the main test", s.slots.filter(function (x) { return min(x.t) < min(s.label); })) +
        part("Speaking after the main test", s.slots.filter(function (x) { return min(x.t) >= min(s.label); })) + "</div>";
    }
    if (s) html += dayView(s, s.speaking ? draft.speak : "", true);
    app.innerHTML = html;
    var done = s && (!s.speaking || draft.speak);
    var same = own && s && own.session === s.label && own.speak === (s.speaking ? draft.speak : "");
    action(!s ? "Choose a session" : !done ? "Choose a speaking time" : same ? "This is your time now" : own ? "Save the new time" : "Continue", own ? "save" : "to-details", !done || same);
  }

  function details() {
    var verified = S.phone && digits9(S.phone) === digits9(draft.phone);
    app.innerHTML = steps() + "<h1>Who is taking the test?</h1>" +
      '<div class="field"><label for="name">Full name</label><div class="input' + (problems.name ? " bad" : "") + '"><input id="name" autocomplete="name" autocapitalize="words" maxlength="80" placeholder="Ali Valiyev" value="' + esc(draft.name) + '" aria-describedby="name-h"></div>' +
      '<p id="name-h" class="' + (problems.name ? "err" : "hint") + '">' + (problems.name || "In Latin letters, as in the passport") + "</p></div>" +
      '<div class="field"><label for="phone">Phone number</label><div class="input' + (problems.phone ? " bad" : "") + '"><span class="pre num">+998</span><input id="phone" class="num" type="tel" inputmode="numeric" autocomplete="tel-national" placeholder="90 123 45 67" value="' + esc(prettyPhone(draft.phone)) + '" aria-describedby="phone-h"></div>' +
      '<p id="phone-h" class="' + (problems.phone ? "err" : verified ? "hint good" : "hint") + '">' + (problems.phone || (verified ? "Confirmed by Telegram" : "We call this number if something changes")) + "</p>" +
      (S.phone || !has("6.9") ? (S.phone && !verified ? '<button class="second" data-do="my-phone">Use my Telegram number</button>' : "") : '<button class="second" data-do="phone">Use my Telegram number</button>') + "</div>" +
      '<div class="field"><span class="lab" id="sch">Do you study at Adam &amp; John\'s?</span><div class="seg" role="radiogroup" aria-labelledby="sch">' +
      '<button role="radio" data-do="school" data-id="adam_johns" aria-checked="' + (draft.school === "adam_johns") + '">Yes</button>' +
      '<button role="radio" data-do="school" data-id="other" aria-checked="' + (draft.school === "other") + '">No</button></div>' +
      (problems.school ? '<p class="err">' + problems.school + "</p>" : "") + "</div>";
    action("Continue", "to-review");
  }

  function review() {
    var s = sessionBy("id", draft.sessionId);
    app.innerHTML = steps() + "<h1>Check and book</h1>" + (s ? dayView(s, draft.speak, true) : "") +
      "<dl><div><dt>Date</dt><dd>" + esc(S.regular && S.arrival ? S.arrival : S.testDate || "To be announced") + "</dd></div><div><dt>Name</dt><dd>" + esc(draft.name) + '</dd></div><div><dt>Phone</dt><dd class="num">+998 ' + esc(prettyPhone(draft.phone)) +
      "</dd></div><div><dt>Adam &amp; John's student</dt><dd>" + (draft.school === "adam_johns" ? "Yes" : "No") + "</dd></div></dl>" +
      '<p class="hint">You get your candidate number at once, and reminders in the chat.</p>';
    action("Book my seat", "book");
  }

  function action(label, act, off) {
    bar.innerHTML = label ? '<button class="main" data-do="' + act + '"' + (off ? " disabled" : "") + ">" + esc(label) + "</button>" : "";
  }

  function draw(keep) {
    ({ home: home, time: time, details: details, review: review })[screen]();
    if (has("6.1")) {
      if (screen === "home") tg().BackButton.hide(); else tg().BackButton.show();
      if (has("6.2")) { if (screen === "home") tg().disableClosingConfirmation(); else tg().enableClosingConfirmation(); }
    } else if (screen !== "home") {
      app.insertAdjacentHTML("afterbegin", '<button class="back" data-do="back">Back</button>');
    }
    if (!keep) scrollTo(0, 0);
  }
  function go(to) { screen = to; draw(); }
  function goBack() {
    if (busy) return;
    keepInputs();
    if (screen === "review") go("details");
    else if (screen === "details" && !S.regular) go("time");
    else { problems = {}; go("home"); }
  }

  function keepInputs() {
    var n = document.getElementById("name"), p = document.getElementById("phone");
    if (n) draft.name = n.value.replace(/\s+/g, " ").trim();
    if (p) draft.phone = digits9(p.value);
  }
  function checkDetails() {
    problems = {};
    if (!/^[A-Za-z][A-Za-z '\-]+$/.test(draft.name)) problems.name = "Write the full name in Latin letters";
    else if (draft.name.indexOf(" ") === -1) problems.name = "Write both the first name and the surname";
    if (draft.phone.length !== 9) problems.phone = "The number needs 9 digits after +998";
    if (!draft.school) problems.school = "Please choose one";
    return !Object.keys(problems).length;
  }

  // ---- actions -----------------------------------------------------------
  var turn = 0; // an answer asked for before a change must not bring the old state back
  function work(promise) {
    busy = true;
    turn++;
    var b = bar.querySelector(".main");
    if (b) b.classList.add("busy");
    return promise.then(function (r) {
      busy = false;
      if (r.state) S = r.state;
      if (!r.ok) { buzz("error"); if (b) b.classList.remove("busy"); }
      return r;
    });
  }

  function send(change) {
    var body = change ? { cn: draft.cn, sessionId: draft.sessionId, speak: draft.speak } : draft;
    work(api("register", body)).then(function (r) {
      if (r.ok) {
        buzz("success");
        var t = S.mine.filter(function (x) { return x.cn === r.cn; })[0];
        toast(!change ? "Your seat is booked" : "Saved: " + (t ? t.session + (t.speak ? ", speaking at " + t.speak : "") : "the new time"));
        draft.cn = "";
        return go("home");
      }
      if (/^(SESSION|SPEAKING)/.test(r.error)) {
        if (r.error !== "SPEAKING_SLOT_FULL" && r.error !== "SPEAKING_NEEDED") draft.sessionId = "";
        draft.speak = "";
        go("time");
      } else if (r.error === "NAME" || r.error === "PHONE") {
        problems = r.error === "NAME" ? { name: "Write the full name in Latin letters" } : { phone: "Please check this number" };
        return go("details");
      } else if (r.error === "CLOSED" || r.error === "ALREADY_YOURS" || r.error === "NOT_FOUND") go("home");
      toast(say(r.error));
    });
  }

  function sharePhone() {
    if (!has("6.9")) return toast("Press \u201cMy results\u201d in the bot to confirm your number.");
    tg().requestContact(function (ok, e) {
      if (!ok || !e || !e.response) return;
      keepInputs();
      work(api("phone", { contact: e.response })).then(function (r) {
        if (!r.ok) return toast(say(r.error));
        S = r;
        draft.phone = digits9(S.phone);
        delete problems.phone;
        buzz("success");
        if (screen === "home" && !S.results.length) toast("Number confirmed. There are no results for it yet.");
        draw(true);
      });
    });
  }

  function askCancel(cn) {
    var t = S.mine.filter(function (x) { return x.cn === cn; })[0];
    var d = document.createElement("dialog");
    d.innerHTML = "<h2 style=\"margin:0\">Cancel this seat?</h2><p>" + esc(t.name) + ", " + esc(t.session) + ". The seat goes to someone else straight away.</p>" +
      '<button class="danger" value="yes">Cancel the seat</button><button class="keep" value="no">Keep it</button>';
    document.body.appendChild(d);
    d.addEventListener("close", function () { d.remove(); });
    d.addEventListener("click", function (e) {
      if (e.target === d || e.target.value === "no") return d.close();
      if (e.target.value !== "yes") return;
      d.close();
      work(api("cancel", { cn: cn })).then(function (r) {
        toast(r.ok ? "The seat is cancelled" : say(r.error));
        draw(true);
      });
    });
    d.showModal();
  }

  var ACTIONS = {
    back: goBack,
    start: function () {
      draft = { cn: "", sessionId: "", speak: "", name: "", phone: "", school: "" };
      problems = {};
      if (!S.mine.length) {
        var name = [S.user.first, S.user.last].join(" ").trim();
        if (/^[A-Za-z][A-Za-z '\-]+$/.test(name)) draft.name = name;
        draft.phone = digits9(S.phone);
      }
      go(S.regular ? "details" : "time");
    },
    change: function (el) {
      var t = S.mine.filter(function (x) { return x.cn === el.dataset.cn; })[0];
      var s = sessionBy("label", t.session);
      draft.cn = t.cn; draft.sessionId = s ? s.id : ""; draft.speak = t.speak;
      go("time");
    },
    session: function (el) {
      if (draft.sessionId !== el.dataset.id) draft.speak = "";
      draft.sessionId = el.dataset.id;
      buzz("pick");
      draw(true);
      var next = document.getElementById("speaking");
      if (next) next.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    },
    slot: function (el) { draft.speak = el.dataset.id; buzz("pick"); draw(true); },
    school: function (el) { keepInputs(); draft.school = el.dataset.id; delete problems.school; buzz("pick"); draw(true); },
    "to-details": function () { go("details"); },
    "to-review": function () {
      keepInputs();
      if (checkDetails()) return go("review");
      buzz("error");
      draw(true);
      var bad = app.querySelector(".input.bad input");
      if (bad) bad.focus();
    },
    book: function () { send(false); },
    save: function () { send(true); },
    phone: sharePhone,
    "my-phone": function () { keepInputs(); draft.phone = digits9(S.phone); delete problems.phone; draw(true); },
    confirm: function (el) {
      work(api("confirm", { cn: el.dataset.cn })).then(function (r) {
        if (r.ok) buzz("success");
        toast(r.ok ? "Your seat is confirmed" : say(r.error));
        draw(true);
      });
    },
    "ask-cancel": function (el) { askCancel(el.dataset.cn); },
    document: function (el) {
      el.disabled = true;
      api("document", { cn: el.dataset.cn }).then(function (r) {
        el.disabled = false;
        toast(r.ok ? "On its way to your chat" : say(r.error));
      });
    },
    fold: function (el) {
      open = open === el.dataset.id ? "" : el.dataset.id;
      draw(true);
      var again = app.querySelector('[data-do="fold"][data-id="' + el.dataset.id + '"]');
      if (again) again.focus({ preventScroll: true });
    },
    map: function (el, e) { if (has("6.1")) { e.preventDefault(); tg().openLink(el.href); } },
    stats: function () { location.href = "/me"; },
    reload: function () { load(); },
  };

  document.addEventListener("click", function (e) {
    var el = e.target.closest("[data-do]");
    if (!el || el.disabled || busy) return;
    var f = ACTIONS[el.dataset.do];
    if (f) f(el, e);
  });
  document.addEventListener("input", function (e) {
    if (e.target.id !== "phone") return;
    var before = e.target.value;
    var next = prettyPhone(before);
    // Do not move the cursor while someone corrects a digit in the middle.
    if (e.target.selectionStart === before.length) e.target.value = next;
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && /^(name|phone)$/.test(e.target.id || "")) { e.preventDefault(); e.target.blur(); ACTIONS["to-review"](); }
  });

  function wall(title, text, button) {
    app.innerHTML = '<div class="center"><h1>' + title + '</h1><p class="sub">' + text + "</p>" + button + "</div>";
    bar.innerHTML = "";
  }

  function load() {
    if (!initData) {
      wall("Open this in Telegram", "Registration, changes and results are in our Telegram bot.", '<a class="main" href="' + BOT + '">Open the bot</a>');
      return;
    }
    api("state").then(function (r) {
      if (!r.ok) {
        wall("The page could not be loaded", say(r.error), '<button class="main" data-do="reload">Try again</button>');
        return;
      }
      S = r;
      var want = new URLSearchParams(location.search).get("change");
      if (want && !S.closed && !S.regular && S.mine.some(function (t) { return t.cn === want && t.confirmed; })) {
        history.replaceState(null, "", location.pathname + location.hash);
        return ACTIONS.change({ dataset: { cn: want } });
      }
      draw();
    });
  }

  // Other people book too: the seats on screen follow while the page is open.
  function follow() {
    if (!S || busy || document.hidden || (screen !== "home" && screen !== "time")) return;
    var mine = turn;
    api("state").then(function (r) {
      if (!r.ok || busy || mine !== turn || JSON.stringify(r) === JSON.stringify(S)) return;
      S = r;
      if (screen !== "home" && screen !== "time") return;
      var s = sessionBy("id", draft.sessionId), x = s && s.slots.filter(function (t) { return t.t === draft.speak; })[0], own = held();
      if (screen === "time" && x && !x.left && !(own && own.speak === x.t)) draft.speak = "";
      draw(true);
    });
  }
  setInterval(follow, 15000);
  document.addEventListener("visibilitychange", follow);

  var script = document.getElementById("tgjs");
  onTelegram();
  script.addEventListener("load", function () { var had = initData; onTelegram(); if (!had) load(); });
  if (initData) load();
  else setTimeout(function () { if (!S && !initData) load(); }, 1500);
})();
