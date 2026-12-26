// One person's own page, three quiet places: Results (each test, press Listening or Reading for
// its stats), Progress (all tests together, one graph at a time) and Account. The seat for the
// next test is "My test" (/register).
(function () {
  "use strict";
  var page = document.getElementById("page"), esc = Breakdown.esc, band = Breakdown.band, NAME = { listening: "Listening", reading: "Reading", writing: "Writing", speaking: "Speaking", overall: "Overall" }, ALL = ["listening", "reading", "writing", "speaking", "overall"];
  var data = null, who = "", skill = "listening", open = "", every = false, places = {}, here = location.hash;
  if ("scrollRestoration" in history) history.scrollRestoration = "manual";
  function day(at, short) { var d = new Date(at); return isNaN(d) || !at ? "" : d.toLocaleDateString("en-GB", short ? { day: "numeric", month: "short" } : { day: "numeric", month: "long", year: "numeric" }); }
  function names() { var n = []; data.tests.forEach(function (t) { if (t.name && n.indexOf(t.name) < 0) n.push(t.name); }); return n; }
  function tests() { return names().length > 1 ? data.tests.filter(function (t) { return t.name === who; }) : data.tests; }
  function people() { var n = names(); return n.length < 2 ? "" : '<div class="who" role="group" aria-label="Whose tests">' + n.map(function (x) { return '<button type="button" aria-pressed="' + (x === who) + '" data-who="' + esc(x) + '">' + esc(x) + "</button>"; }).join("") + "</div>"; }

  // Writing and Speaking come from a teacher, usually within days.
  function waits(x, s) { return (s === "writing" || s === "speaking") && x.state !== "taking" && !/^\d/.test(x[s]) && (/^\d/.test(x.listening) || /^\d/.test(x.reading)) && Date.now() - Date.parse(x.at) < 14 * 864e5; }

  // ---------- Results ----------
  function results() {
    var t = data.test, seat = data.seats[0], list = tests(), date = esc((t.weekday ? t.weekday + ", " : "") + t.date);
    var book = seat && seat.noSeat === "session" ? "<p>We are sorry: your session was cancelled and the others are full. If a seat becomes free, we give it to you and write to you in Telegram.</p>"
      : seat ? "<p>Your test is on <b>" + date + "</b> at <b>" + esc(seat.session) + "</b>. The bands for Listening and Reading appear here as soon as you finish.</p>"
      : "<p>The bands for Listening and Reading appear here as soon as you finish a test.</p>" + (!t.closed && t.date ? '<p><a class="go" href="/register">Register for ' + date + "</a></p>" : "");
    return "<h1>Your results</h1>" + people() + (list.length ? list.map(function (x, i) {
      // The newest test, its question types, then the earlier ones.
      return (i ? "" : '<ul class="tests">') + (i === 1 ? '</ul><div id="types"></div><h2 class="earlier">Earlier tests</h2><ul class="tests">' : "") + "<li><h2>" + esc(x.test) + "<small>" + esc(x.state === "taking" ? "Being taken now" : day(x.at)) + "</small>" + (x.file ? '<a class="file" href="/api/account/file?cn=' + encodeURIComponent(x.cn) + "&test=" + encodeURIComponent(x.testId) + '" target="_blank" rel="noopener">Answers and essays</a>' : "") + "</h2>" + ALL.map(function (s) {
        var in1 = "<span>" + NAME[s] + "</span><b>" + band(x[s]) + "</b>";
        return Breakdown.has(x, s) ? '<a class="cell" href="#' + [x.cn, x.testId, s].map(encodeURIComponent).join("/") + '" aria-label="' + NAME[s] + " " + band(x[s]) + ', see the stats">' + in1 + "<em>See stats</em></a>" : '<div class="cell">' + in1 + (waits(x, s) ? "<em>Not marked yet</em>" : "") + "</div>";
      }).join("") + "</li>";
    }).join("") + "</ul>" + (list.length === 1 ? '<div id="types"></div>' : "") + (list.some(function (x) { return !x.marks && x.state !== "taking"; }) ? '<p class="quiet">Tests without “See stats” were taken before question stats existed. Only their bands were kept.</p>' : "")
      : '<div class="empty"><h2>No results yet</h2>' + book + (data.phone ? "" : '<p class="quiet">Took a test before? <a data-telegram href="https://t.me/ajmockbot?start=results" target="_blank" rel="noopener">Confirm your phone number in the bot</a> to find it.</p>') + "</div>");
  }

  // ---------- Progress ----------
  var graphs = [], picked = { all: false, skill: "listening", more: false };
  // One line, one scale. points: {v, label, title}; the numbers are written on the line itself.
  function graph(box, points, scale, move) {
    var W = Math.max(260, box.clientWidth), H = scale.h || 250, L = scale.step > 1 ? 54 : 40, R = 26, T = 30, B = 34, n = points.length, fit = Math.max(1, Math.ceil(n / Math.max(2, Math.floor((W - L) / 84))));
    var x = function (i) { return L + 16 + (n > 1 ? i * (W - L - R - 16) / (n - 1) : 0); }, y = function (v) { return T + (scale.max - v) * (H - T - B) / (scale.max - scale.min); }, s = "";
    for (var v = scale.min; v <= scale.max; v += scale.step) s += '<line x1="' + L + '" x2="' + W + '" y1="' + y(v) + '" y2="' + y(v) + '"/><text class="ax" x="' + (L - 10) + '" y="' + (y(v) + 4.5) + '">' + scale.say(v) + "</text>";
    s += '<polyline pathLength="1" points="' + points.map(function (p, i) { return x(i).toFixed(1) + "," + y(p.v).toFixed(1); }).join(" ") + '"/>';
    points.forEach(function (p, i) {
      var last = i === n - 1, told = last || (n - 1 - i) % fit === 0;
      s += '<g><title>' + esc(p.title) + '</title><circle class="hit" r="16" cx="' + x(i) + '" cy="' + y(p.v) + '"/><circle class="dot" r="5" cx="' + x(i) + '" cy="' + y(p.v) + '"/>' + (told ? '<text class="val" x="' + x(i) + '" y="' + (y(p.v) - 13) + '">' + p.label + '</text><text class="day" x="' + x(i) + '" y="' + (H - 8) + '">' + esc(p.day) + "</text>" : "") + "</g>";
    });
    box.innerHTML = '<svg class="' + (move ? "move" : "") + '" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="' + esc(points.map(function (p) { return p.title; }).join(". ")) + '">' + s + "</svg>";
  }
  function progress() {
    var list = tests().slice().reverse(), can = ALL.filter(function (s) { return list.some(function (t) { return Stats.band(t[s]) !== null; }); });
    graphs = [];
    if (!can.length) return "<h1>Your progress</h1>" + people() + '<div class="empty"><h2>Nothing to compare yet</h2><p>After two tests this page shows whether you are getting better.</p></div>';
    if (can.indexOf(skill) < 0) skill = can[0];
    var pts = list.filter(function (t) { return Stats.band(t[skill]) !== null; }).map(function (t) { var b = Stats.band(t[skill]); return { v: b, label: b.toFixed(1), day: day(t.at, true), title: t.test + ", " + day(t.at) + ": " + b.toFixed(1) }; });
    var a = pts[0].v, z = pts[pts.length - 1].v, d = Math.abs(z - a), by = d + (d === 1 ? " band" : d < 1 ? " of a band" : " bands"); if (d === 0.5) by = "half a band";
    var said = pts.length < 2 ? "One test so far. The graph starts with your second one." : z > a ? "You improved by " + by + " since your first test." : z < a ? "You are " + by + " below your first test." : "The same band as in your first test.";
    var html = "<h1>Your progress</h1>" + people() + '<div class="pick" role="group" aria-label="Skill">' + can.map(function (s) { return '<button type="button" aria-pressed="' + (s === skill) + '" data-skill="' + s + '">' + NAME[s] + "</button>"; }).join("") + '</div><section class="trend"><p class="said ' + (pts.length < 2 || z === a ? "" : z > a ? "up" : "down") + '"><b>' + z.toFixed(1) + "</b><span>" + said + "</span></p>" + (pts.length > 1 ? '<div class="graph" id="main"></div>' : "") + "</section>";
    if (pts.length > 1) graphs.push(["main", pts, { min: Math.max(0, Math.floor(Math.min.apply(null, pts.map(function (p) { return p.v; }))) - 1), max: Math.min(9, Math.ceil(Math.max.apply(null, pts.map(function (p) { return p.v; }))) + 1), step: 1, say: String }]);
    if (skill !== "listening" && skill !== "reading") return html;
    var s = Stats.read(tests()), types = s.types.filter(function (e) { return e.module === skill; });
    if (!types.length) return html + '<p class="quiet">Question types appear here after your next test.</p>';
    var papers = list.filter(function (t) { return Breakdown.has(t, skill); }).length;
    return html + '<section class="kinds"><h2>Question types</h2><p class="quiet">' + (papers === 1 ? "From one test" : "From " + papers + " tests together") + ", hardest first." + (papers > 1 ? " Press one for its graph." : "") + "</p><ul>" + types.slice(0, every ? 99 : 5).map(function (e, i) {
      var way = e.change === null ? "" : e.change >= 0.15 ? "up" : e.change <= -0.15 ? "down" : "even", id = "k" + i, on = open === e.name && e.runs.length > 1;
      if (on) graphs.push([id, e.runs.map(function (r) { var v = Math.round(r.right / r.n * 100); return { v: v, label: v + "%", day: day(r.at, true), title: r.test + ", " + day(r.at) + ": " + r.right + " of " + r.n + " right" }; }), { min: 0, max: 100, step: 50, h: 170, say: function (v) { return v + "%"; } }]);
      var line = "<span>" + esc(e.name) + '</span><span class="bd-bar" aria-hidden="true"><i style="width:' + (e.rate * 100).toFixed(1) + '%"></i></span><b>' + Math.round(e.rate * 100) + '%</b><em class="' + way + '">' + ({ up: "Improving", down: "Slipping", even: "Steady" }[way] || "") + "</em>";
      return "<li>" + (e.runs.length > 1 ? '<button type="button" aria-expanded="' + on + '" data-kind="' + esc(e.name) + '">' + line + "</button>" : '<div class="flat">' + line + "</div>") + (on ? '<div class="more"><div class="graph" id="' + id + '"></div><p>' + esc(e.tip) + "</p></div>" : "") + "</li>";
    }).join("") + "</ul>" + (types.length > 5 ? '<button type="button" class="all" id="every">' + (every ? "Show the five hardest" : "Show all " + types.length + " types") + "</button>" : "") + "</section>";
  }
  // moving: the graph that is new on the screen draws its line, the others stay as they are
  function plot(moving) { graphs.forEach(function (g) { var e = document.getElementById(g[0]); if (e) graph(e, g[1], g[2], moving === "all" || (moving === "main") === (g[0] === "main") && !!moving); }); }

  // ---------- Account ----------
  function account() {
    var d = data;
    Account.ask("devices").then(function (r) { var e = document.getElementById("dev"); if (e && r.ok) e.innerHTML = (window.TgWindow ? "<span>Telegram <b>this window</b></span>" : "") + r.devices.map(function (x) { return "<span>" + esc(x.device) + (x.here ? " <b>this one</b>" : ", last used " + esc(day(x.seen))) + "</span>"; }).join(""); });
    return "<h1>Your account</h1><dl><div><dt>Telegram</dt><dd>" + esc(d.user.name) + (d.user.username ? " (@" + esc(d.user.username) + ")" : "") + "</dd></div><div><dt>Phone</dt><dd>" + (d.phone ? esc(d.phone) : 'Not confirmed. <a data-telegram href="https://t.me/ajmockbot?start=results" target="_blank" rel="noopener">Confirm it in the bot</a> to find tests you took earlier.') + '</dd></div><div><dt>Signed in on</dt><dd id="dev">…</dd></div></dl><p class="acts"><button type="button" id="out">Sign out</button></p><details class="rare"><summary>More</summary><p class="acts"><button type="button" id="outall">Sign out on every device</button><button type="button" id="gone" class="bad">Delete my account</button></p></details>';
  }

  // ---------- moving between them; every place has its own address, so Back works ----------
  function draw(still, moving) {
    if (!data) return;
    var h = location.hash.slice(1), n = names(), m = h.split("/").map(decodeURIComponent), t = m.length === 3 && data.tests.filter(function (x) { return x.cn === m[0] && x.testId === m[1]; })[0], tab = h === "progress" || h === "account" ? h : "results";
    if (n.length && n.indexOf(who) < 0) who = n[0];
    if (t && t.name && n.length > 1) who = t.name;
    page.className = still ? "" : "enter";
    page.innerHTML = t && Breakdown.has(t, m[2]) ? Breakdown.html(t, m[2], { back: "All results", sub: t.test + ", " + day(t.at) }) : tab === "progress" ? progress() : tab === "account" ? account() : results();
    var types = document.getElementById("types");
    if (types) Breakdown.kinds(types, tests(), tests()[0], picked, tests().length > 1 ? '<a class="bk-link" href="#progress">See how each type changes</a>' : "");
    Shell.at(tab);
    page.setAttribute("aria-busy", "false"); plot(still ? moving : "all");
  }
  window.addEventListener("hashchange", function () { var to = location.hash; draw(); scrollTo(0, places[to] || 0); here = to; page.focus({ preventScroll: true }); });
  addEventListener("scroll", function () { if (location.hash === here) places[here] = scrollY; }, { passive: true });
  var wide = innerWidth; addEventListener("resize", function () { if (innerWidth !== wide) { wide = innerWidth; plot(); } });

  document.addEventListener("click", function (e) {
    var b = e.target.closest("button"); if (!b) return;
    var again = function (sel, moving) { draw(true, moving); var x = page.querySelector(sel); if (x) x.focus({ preventScroll: true }); };
    if (b.dataset.who) { who = b.dataset.who; again('.who [aria-pressed="true"]', "main"); }
    if (b.dataset.skill) { skill = b.dataset.skill; open = ""; every = false; again('.pick [aria-pressed="true"]', "main"); }
    if (b.dataset.kind) { open = open === b.dataset.kind ? "" : b.dataset.kind; again('[data-kind="' + b.dataset.kind.replace(/"/g, "") + '"]', "kind"); }
    if (b.id === "every") { every = !every; again("#every"); }
    if (b.hasAttribute("data-back")) location.hash = "";
    if (b.dataset.part) { var p = location.hash.split("/"); places[p[0] + "/" + p[1] + "/" + b.dataset.part] = 0; location.replace(p[0] + "/" + p[1] + "/" + b.dataset.part); }
    if (b.id === "theme-toggle-btn") { var n = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; document.documentElement.dataset.theme = n; try { localStorage.setItem("theme", n); } catch (x) {} label(); }
    if (b.id === "out" || b.id === "outall") Account.ask("out", { all: b.id === "outall" }).then(function () { location.href = "/"; });
    if (b.id === "gone") {
      if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = "Press again to delete it"; b.insertAdjacentHTML("afterend", '<span class="quiet" role="status">Your sign-in and your name are removed. Your results stay with the test centre.</span>'); return; }
      Account.ask("remove", {}).then(function () { location.href = "/"; });
    }
  });
  function label() {
    document.getElementById("theme-toggle-btn").innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (document.documentElement.dataset.theme === "dark"
      ? '<circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4"/>' : '<path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z"/>') + "</svg>";
  }
  label();

  function load() {
    Account.ask("me").then(function (r) {
      if (r.ok) {
        r.tests = Stats.newest(r.tests); data = r;
        // The teacher's sheet is being looked at right now: new marks are here in a few seconds.
        if (r.checking) setTimeout(again, 7000);
        return draw();
      }
      var out = r.error === "SIGN_IN";
      if (out && window.TgWindow) { page.innerHTML = '<div class="empty"><h1>This window is too old</h1><p>Close it and open it again from the bot.</p></div>'; page.setAttribute("aria-busy", "false"); return; }
      page.innerHTML = '<div class="empty"><h1>' + (out ? "Your own page" : "The page could not be loaded") + "</h1><p>" + (out ? "Sign in to see your results and your progress." : "Check your internet connection and try again.") + "</p>" + (out ? '<button type="button" class="go" data-signin="/me">Sign in with Telegram</button>' : '<button type="button" class="go" onclick="location.reload()">Try again</button>') + "</div>";
      if (out) Account.signIn("/me");
    });
  }
  document.addEventListener("account-in", load);
  function again() { Account.ask("me").then(function (r) { if (!r.ok) return; r.tests = Stats.newest(r.tests); r.checking = data.checking; if (JSON.stringify(r) !== JSON.stringify(data)) { data = r; draw(true); } }); }
  // A test may be going on: the page follows it.
  setInterval(function () { if (data && !document.hidden && data.tests.some(function (t) { return t.state === "taking"; })) again(); }, 20000);
  load();
})();
