// One person's own page: the next test, what goes wrong in Listening and Reading, and every test taken.
(function () {
  "use strict";
  var page = document.getElementById("page"), tip = document.getElementById("tip"), SKILLS = ["listening", "reading", "writing", "speaking"], NAME = { listening: "Listening", reading: "Reading", writing: "Writing", speaking: "Speaking", overall: "Overall" };
  var data = null, who = "", side = "all", SAID = ["Wrong", "Right", "Left empty"], CLS = ["no", "yes", "none"];
  function esc(v) { return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return "&#" + c.charCodeAt(0) + ";"; }); }
  function pct(x) { return Math.round(x * 100) + "%"; }
  function many(n, one) { return n + " " + one + (n === 1 ? "" : "s"); }
  function day(at, year) { var d = new Date(at); return isNaN(d) || !at ? "" : d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: year ? "numeric" : undefined }); }
  function comma(v) { return v && v !== "-" ? esc(v) : "–"; }

  // The 40 squares of an answer sheet, or as many as there are: filled right, struck wrong, hollow empty.
  function squares(list, m, numbers) {
    return '<span class="sq' + (numbers ? " num" : "") + '">' + list.map(function (x) {
      var n = numbers ? x[0] : "", v = numbers ? x[2] : x, text = numbers ? "Question " + x[0] + ", " + Stats.info(m, x[1])[0] + ": " + SAID[v].toLowerCase() : SAID[v];
      return '<i class="' + CLS[v] + '" data-tip="' + esc(text) + '"' + (numbers ? ' role="img" aria-label="' + esc(text) + '"' : "") + ">" + n + "</i>";
    }).join("") + "</span>";
  }
  var LEGEND = '<p class="key"><span><i class="yes"></i>Right</span><span><i class="no"></i>Wrong</span><span><i class="none"></i>Left empty</span></p>';

  function hero(d, tests) {
    var t = d.test, seat = d.seats[0], last = tests[0], html = '<section class="me-hero"><div class="me-in"><div><h1>' + esc((who || d.user.name || "Welcome").split(" ")[0]) + ", " + (tests.length ? "here is where you stand" : "welcome") + "</h1>";
    if (seat) html += '<p class="lead">Your next test is on <b>' + esc((t.weekday ? t.weekday + ", " : "") + t.date) + "</b> at <b>" + esc(seat.session) + "</b>" + (seat.speak ? ", speaking at <b>" + esc(seat.speak) + "</b>" : "") + ". Candidate number <b>" + esc(seat.cn) + "</b>.</p><p><a class=\"go ghost\" href=\"/register\">See your seat</a></p>";
    else if (!t.closed && t.date) html += '<p class="lead">The next test is on <b>' + esc((t.weekday ? t.weekday + ", " : "") + t.date) + '</b>. You have no seat yet.</p><p><a class="go" href="/register">Book a seat</a></p>';
    else html += '<p class="lead">The next test date will be announced in the bot.</p>';
    html += "</div>";
    if (last) {
      html += '<div class="last"><h2>' + (last.state === "taking" ? "Being taken now" : "Latest result") + "<small>" + esc([last.test, day(last.at, true)].filter(Boolean).join(", ")) + "</small></h2>" + SKILLS.concat("overall").map(function (s) {
        var b = Stats.band(last[s]), cells = "";
        for (var i = 1; i <= 18; i++) cells += '<i class="' + (b !== null && i <= b * 2 ? "on" : "") + '" style="--i:' + i + '"></i>';
        return '<div class="line' + (s === "overall" ? " all" : "") + '"><span>' + NAME[s] + '</span><span class="steps" aria-hidden="true">' + cells + "</span><b>" + (b === null ? '<small title="Your teacher has not given this mark yet">not yet</small>' : comma(last[s])) + "</b></div>";
      }).join("") + "</div>";
    }
    return html + "</div></section>";
  }

  function focus(s) {
    if (!s.questions) return '<section class="me-in"><h2>What goes wrong, and why</h2><div class="blank"><div class="ghosts" aria-hidden="true">' + squares([1, 1, 0, 1, 2, 1, 0, 1, 1, 0, 1, 1]) + "</div><p>After your next test this page shows every question you got right or wrong, by type. Tests you took before this page existed kept only their bands.</p></div></section>";
    var html = '<section class="me-in"><h2>Work on these first</h2><p class="under">From ' + many(s.questions, "question") + " in Listening and Reading. The lowest shares of right answers come first.</p>" + LEGEND;
    if (!s.focus.length) html += '<p class="blank">' + (s.types.some(function (e) { return e.n >= 4; }) ? "You answer at least 8 out of 10 right in every type. Keep that up." : "There are too few questions of each type yet to say what is hard for you. One more test will show it.") + "</p>";
    html += '<div class="focus">' + s.focus.map(function (e, i) {
      var marks = [].concat.apply([], e.runs.map(function (r) { return r.marks; })).slice(-60);
      return '<article style="--n:' + i + '"><div class="big"><b>' + pct(e.rate) + "</b><span>" + e.right + " of " + e.n + ' right</span></div><div><h3>' + esc(e.name) + "<small>" + NAME[e.module] + "</small></h3>" + squares(marks) + "<p>" + esc(e.tip) + "</p>" + (e.empty ? '<p class="hint">You left ' + many(e.empty, "question") + " empty. There is no penalty for a guess in IELTS.</p>" : "") + "</div></article>";
    }).join("") + "</div>";
    return html + "</section>";
  }

  function types(s) {
    if (!s.questions) return "";
    return '<section class="me-in"><h2>Every question type</h2><div class="two">' + ["listening", "reading"].map(function (m) {
      var list = s.types.filter(function (e) { return e.module === m; }), parts = s.parts.filter(function (p) { return p.module === m; });
      if (!list.length) return "";
      return "<div><h3>" + NAME[m] + '</h3><table class="types"><thead><tr><th>Type</th><th>Right</th><th><span class="sr">Share</span></th></tr></thead><tbody>' + list.map(function (e) {
        var up = e.change !== null && Math.abs(e.change) >= 0.1 ? '<small class="' + (e.change > 0 ? "up" : "down") + '">' + (e.change > 0 ? "▲ better" : "▼ worse") + " last time</small>" : "";
        return "<tr><td>" + esc(e.name) + up + "</td><td>" + e.right + " / " + e.n + '</td><td><span class="bar" data-tip="' + esc(e.name + ": " + pct(e.rate) + " right") + '"><i style="width:' + (e.rate * 100).toFixed(1) + '%"></i></span><b>' + pct(e.rate) + "</b></td></tr>";
      }).join("") + "</tbody></table><p class=\"parts\">" + parts.map(function (p) { return "<span>Part " + p.part + " <b>" + pct(p.right / p.n) + "</b></span>"; }).join("") + "</p></div>";
    }).join("") + "</div></section>";
  }

  // One small chart for each skill, all on the same scale.
  function progress(tests) {
    var html = SKILLS.map(function (s) {
      var pts = tests.slice().reverse().map(function (t) { return { b: Stats.band(t[s]), t: t }; }).filter(function (p) { return p.b !== null; });
      if (pts.length < 2) return "";
      var W = 260, H = 116, L = 24, x = function (i) { return L + 8 + i * (W - L - 22) / (pts.length - 1); }, y = function (b) { return 10 + (9 - b) * (H - 24) / 6; }, clip = function (b) { return Math.max(3, b); };
      var up = pts[pts.length - 1].b - pts[0].b;
      return '<figure><figcaption>' + NAME[s] + "<b>" + String(pts[pts.length - 1].b).replace(".", ",") + "</b><small>" + (up ? (up > 0 ? "up " : "down ") + String(Math.abs(up)).replace(".", ",") + " in total" : "no change") + '</small></figcaption><svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="' + NAME[s] + " bands: " + pts.map(function (p) { return p.b; }).join(", ") + '">' +
        [3, 5, 7, 9].map(function (b) { return '<line x1="' + L + '" x2="' + W + '" y1="' + y(b) + '" y2="' + y(b) + '"/><text x="' + (L - 7) + '" y="' + (y(b) + 4) + '">' + b + "</text>"; }).join("") +
        '<polyline pathLength="1" points="' + pts.map(function (p, i) { return x(i).toFixed(1) + "," + y(clip(p.b)).toFixed(1); }).join(" ") + '"/>' +
        pts.map(function (p, i) { return '<circle class="dot" r="4.5" cx="' + x(i).toFixed(1) + '" cy="' + y(clip(p.b)).toFixed(1) + '"/><circle class="hit" r="14" cx="' + x(i).toFixed(1) + '" cy="' + y(clip(p.b)).toFixed(1) + '" data-tip="' + esc(p.t.test + ", " + day(p.t.at) + ": " + String(p.b).replace(".", ",")) + '"/>'; }).join("") + "</svg></figure>";
    }).join("");
    return html ? '<section class="me-in"><h2>Your bands over time</h2><div class="charts">' + html + "</div></section>" : "";
  }

  function list(tests) {
    if (!tests.length) return "";
    return '<section class="me-in"><h2>Your tests</h2>' + tests.map(function (t, i) {
      var sheet = ["listening", "reading"].map(function (m) {
        var l = t.marks && t.marks[m];
        if (!l) return "";
        var right = l.filter(function (x) { return x[2] === 1; }).length;
        return "<div><h4>" + NAME[m] + " <small>" + right + " of " + l.length + " right</small></h4>" + squares(l, m, true) + "</div>";
      }).join("");
      var bands = SKILLS.concat("overall").map(function (s) { return "<span" + (s === "overall" ? ' class="all"' : "") + "><small>" + NAME[s] + "</small><b>" + comma(t[s]) + "</b></span>"; }).join("");
      return '<details class="test"' + (i === 0 && sheet ? " open" : "") + "><summary><strong>" + esc(t.test) + "<small>" + esc(day(t.at, true)) + '</small></strong><span class="bands">' + bands + "</span></summary><div class=\"sheet\">" + (sheet ? sheet + LEGEND : "<p>Only the bands of this test were kept, not the single questions.</p>") + "</div></details>";
    }).join("") + "</section>";
  }

  function account(d) {
    return '<section class="me-in acct"><h2>Your account</h2><dl><div><dt>Telegram</dt><dd>' + esc(d.user.name) + (d.user.username ? " (@" + esc(d.user.username) + ")" : "") + "</dd></div><div><dt>Phone</dt><dd>" + (d.phone ? esc(d.phone) : 'Not confirmed. <a data-telegram href="https://t.me/ajmockbot?start=results" target="_blank" rel="noopener">Confirm it in the bot</a> to find tests you took earlier.') + '</dd></div><div><dt>Signed in on</dt><dd id="dev">…</dd></div></dl>' +
      '<p class="acts"><button type="button" id="outall">Sign out everywhere</button><button type="button" id="gone" class="bad">Delete my account</button></p></section>';
  }

  function draw() {
    var d = data, names = [];
    d.tests.forEach(function (t) { if (t.name && names.indexOf(t.name) < 0) names.push(t.name); });
    if (names.length && names.indexOf(who) < 0) who = names[0];
    var tests = names.length > 1 ? d.tests.filter(function (t) { return t.name === who; }) : d.tests, s = Stats.read(tests);
    page.innerHTML = hero(d, tests) +
      (names.length > 1 ? '<div class="me-in who" role="group" aria-label="Whose tests">' + names.map(function (n) { return '<button type="button" aria-pressed="' + (n === who) + '" data-who="' + esc(n) + '">' + esc(n) + "</button>"; }).join("") + "</div>" : "") +
      focus(s) + types(s) + progress(tests) + list(tests) + account(d);
    page.setAttribute("aria-busy", "false");
    Account.ask("devices").then(function (r) { var e = document.getElementById("dev"); if (e && r.ok) e.innerHTML = r.devices.map(function (x) { return "<span>" + esc(x.device) + (x.here ? " <b>this one</b>" : ", last used " + esc(day(x.seen))) + "</span>"; }).join(""); });
    var shown = "IntersectionObserver" in window ? new IntersectionObserver(function (l) { l.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add("seen"); shown.unobserve(e.target); } }); }, { rootMargin: "0px 0px -8% 0px" }) : null;
    Array.prototype.forEach.call(page.querySelectorAll("section, article, figure"), function (e) { if (shown) shown.observe(e); else e.classList.add("seen"); });
  }

  // ---- hints on the marks ----
  function hint(e) {
    var t = e.target.closest && e.target.closest("[data-tip]");
    if (!t) { tip.hidden = true; return; }
    tip.textContent = t.getAttribute("data-tip"); tip.hidden = false;
    var r = t.getBoundingClientRect(), w = tip.offsetWidth;
    tip.style.left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 8)) + "px";
    tip.style.top = (r.top > 50 ? r.top - tip.offsetHeight - 8 : r.bottom + 8) + "px";
  }
  document.addEventListener("pointerover", hint); document.addEventListener("scroll", function () { tip.hidden = true; }, true);

  document.addEventListener("click", function (e) {
    var b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.who) { who = b.dataset.who; draw(); var on = page.querySelector('[aria-pressed="true"]'); if (on) on.focus(); }
    if (b.id === "theme") { var n = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; document.documentElement.dataset.theme = n; try { localStorage.setItem("theme", n); } catch (x) {} label(); }
    if (b.id === "out" || b.id === "outall") Account.ask("out", { all: b.id === "outall" }).then(function () { location.href = "/"; });
    if (b.id === "gone") {
      if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = "Press again to delete it"; document.getElementById("say").textContent = "Your sign-in and your name are removed. Your results stay with the test centre."; b.insertAdjacentHTML("afterend", "<span class=\"hint\">Your sign-in and your name are removed. Your results stay with the test centre.</span>"); return; }
      Account.ask("remove", {}).then(function () { location.href = "/"; });
    }
  });
  function label() { document.getElementById("theme").textContent = document.documentElement.dataset.theme === "dark" ? "Light" : "Dark"; }
  label();

  function load() {
    Account.ask("me").then(function (r) {
      if (r.ok) { r.tests = Stats.newest(r.tests); data = r; document.getElementById("out").hidden = false; return draw(); }
      page.innerHTML = '<section class="me-hero"><div class="me-in"><div><h1>' + (r.error === "SIGN_IN" ? "Your own page" : "The page could not be loaded") + '</h1><p class="lead">' + (r.error === "SIGN_IN" ? "Sign in to see your tests, your bands and the kinds of questions you get wrong." : "Check your internet connection and try again.") + "</p><p>" + (r.error === "SIGN_IN" ? '<button type="button" class="go" data-signin="/me">Sign in with Telegram</button>' : '<button type="button" class="go" onclick="location.reload()">Try again</button>') + "</p></div></div></section>";
      if (r.error === "SIGN_IN") Account.signIn("/me");
    });
  }
  document.addEventListener("account-in", load);
  // A test may be going on: the page follows it.
  setInterval(function () { if (data && !document.hidden && data.tests.some(function (t) { return t.state === "taking"; })) Account.ask("me").then(function (r) { if (r.ok) r.tests = Stats.newest(r.tests); if (r.ok && JSON.stringify(r) !== JSON.stringify(data)) { data = r; draw(); } }); }, 20000);
  load();
})();
