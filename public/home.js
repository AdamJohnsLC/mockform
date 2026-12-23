// The landing page. Everything on it is a function of how far the page is scrolled, so it runs
// backwards as well as forwards and never waits for a timer.
(function () {
  "use strict";
  var D = document, all = function (s, r) { return Array.prototype.slice.call((r || D).querySelectorAll(s)); };
  var still = matchMedia("(prefers-reduced-motion: reduce)").matches, places = all(".place"), phone = D.documentElement.classList.contains("phone"), world = still && !phone ? null : World.start(D.getElementById("world"));
  var clamp = function (x) { return x < 0 ? 0 : x > 1 ? 1 : x; }, seg = function (p, a, b) { return clamp((p - a) / (b - a)); }, ease = function (t) { return t * t * (3 - 2 * t); };
  var two = function (n) { return (n < 10 ? "0" : "") + n; }, clock = function (s, long) { return (long ? two(Math.floor(s / 60)) : Math.floor(s / 60)) + ":" + two(Math.floor(s % 60)); };
  if (!world) D.documentElement.classList.add("flat");
  if (still) D.documentElement.classList.add("still");

  // ---------- the bar at the bottom, like the question bar of the test ----------
  var NAMES = { start: "Start", listening: "Listening", reading: "Reading", writing: "Writing", speaking: "Speaking", results: "Results", book: "Your seat" }, SQ = { start: 0, listening: 4, reading: 3, writing: 2, speaking: 3, results: 1, book: 1 }, rail = D.getElementById("rail");
  places.forEach(function (s) {
    if (!SQ[s.id]) return;
    var a = D.createElement("a"), b = D.createElement("b"), g = D.createElement("span"); a.href = "#" + s.id; b.textContent = NAMES[s.id]; a.appendChild(b);
    for (var i = 0; i < SQ[s.id]; i++) g.appendChild(D.createElement("i")); a.appendChild(g); rail.appendChild(a); s.link = a; s.cells = all("i", g);
    a.onclick = function (e) { e.preventDefault(); scrollTo({ top: s.top + (s.run ? s.run * .5 : 0), behavior: "smooth" }); history.replaceState(null, "", "#" + s.id); };
  });

  // ---------- the scripted screens ----------
  var steps = {}; // what each place does at progress p
  places.forEach(function (s) {
    var list = [];
    all("[data-type]", s).forEach(function (e) { var text = e.dataset.type, at = e.dataset.at.split(",").map(Number), n = e.dataset.n, was = -1; list.push(function (p) { var k = Math.round(text.length * seg(p, at[0], at[1])); if (k === was) return; was = k; e.textContent = k ? text.slice(0, k) : n || ""; e.classList.toggle("has", k > 0); e.classList.toggle("now", k > 0 && k < text.length); }); });
    all("[data-count]", s).forEach(function (e) { var c = e.dataset.count.split(",").map(Number), from = +(e.dataset.from || 0), was = ""; list.push(function (p) { var v = clock(c[0] + (c[1] - c[0]) * seg(p, from, from ? 1 : c[1] === 0 ? .4 : 1), e.classList.contains("clock")); if (v !== was) e.textContent = was = v; }); });
    all("[data-say]", s).forEach(function (e) { var a = e.dataset.say.split(",").map(Number); list.push(function (p) { e.classList.toggle("on", p >= a[0] && p < a[1]); }); });
    all("[data-lit], [data-on]", s).forEach(function (e) { var a = +(e.dataset.lit || e.dataset.on); list.push(function (p) { e.classList.toggle("on", p >= a); }); });
    all("[data-fill]", s).forEach(function (e) { var a = e.dataset.fill.split(",").map(Number), n = a.shift(), i, c; for (i = 1; i <= 10; i++) { c = D.createElement("i"); c.textContent = i; e.appendChild(c); } e.insertAdjacentHTML("afterbegin", "<b>Part 1</b>"); var cs = all("i", e); list.push(function (p) { for (var k = 0; k < n; k++) cs[k].classList.toggle("done", p >= a[k]); }); });
    all("[data-row]", s).forEach(function (e) {
      var at = +e.dataset.row, g = D.createElement("em"); e.dataset.m.split("").forEach(function (c, i) { var x = D.createElement("i"); x.className = c; x.style.setProperty("--i", i); g.appendChild(x); }); e.appendChild(g);
      list.push(function (p) { e.classList.toggle("on", p >= at); });
    });
    steps[s.id] = list;
  });
  // Reading: the line between the panels, the marker, the note and the pointer.
  (function () {
    var pc = D.querySelector("#reading .pc"), cur = pc.querySelector(".cur"), body = pc.querySelector(".rea"), hl = pc.querySelector(".hl"), keys = pc.dataset.cursor.trim().split(" ").map(function (k) { k = k.split(":"); return { p: +k[0], e: pc.querySelector(k[1]), x: +k[2], y: +k[3] }; });
    function spot(k) { var x = k.e.offsetWidth * k.x, y = k.e.offsetHeight * k.y, e = k.e; while (e && e !== pc) { x += e.offsetLeft; y += e.offsetTop; e = e.offsetParent; } return [x, y]; }
    steps.reading.push(function (p) {
      body.style.setProperty("--w", 46 + 12 * ease(seg(p, .1, .24)) + "%");
      hl.style.setProperty("--h", seg(p, .32, .5) * 100 + "%");
      pc.classList.toggle("asked", p > .5 && p < .6); pc.classList.toggle("noting", p >= .6 && p < .82); pc.classList.toggle("noted", p >= .6);
      var i = 0; while (i < keys.length - 2 && p > keys[i + 1].p) i++;
      var a = spot(keys[i]), b = spot(keys[i + 1]), t = ease(seg(p, keys[i].p, keys[i + 1].p));
      cur.style.transform = "translate(" + (a[0] + (b[0] - a[0]) * t).toFixed(1) + "px," + (a[1] + (b[1] - a[1]) * t).toFixed(1) + "px)";
    });
  })();
  // Writing: the words are counted from what is really on the page.
  (function () { var e = D.querySelector("#writing [data-type]"), wc = D.getElementById("wc"); steps.writing.push(function () { wc.textContent = e.textContent.trim() ? e.textContent.trim().split(/\s+/).length + 187 : 0; }); })();
  // Listening: the voice in the recording.
  var voice = D.getElementById("voice"), vx = voice.getContext("2d");
  function speak(time) {
    vx.clearRect(0, 0, 600, 60); vx.fillStyle = "#1f5fbf";
    for (var i = 0; i < 75; i++) { var h = 3 + 46 * Math.pow(Math.abs(Math.sin(i * .37 + time * 2.1) * Math.sin(i * .11 - time * 1.3)), 1.5) * (.55 + .45 * Math.sin(i * 1.9 + time * 5)); vx.fillRect(i * 8, 30 - h / 2, 4, h); }
  }

  // ---------- scrolling ----------
  var VH = 0, look = [0, 0], aim = [0, 0], tone = "", here = null;
  function measure() { VH = innerHeight; places.forEach(function (s) { s.top = s.offsetTop; s.run = Math.max(0, s.offsetHeight - VH); s.inner = s.querySelector(".hold"); }); }
  function where(y) {
    for (var i = places.length - 1; i > 0; i--) { var s = places[i], b = places[i - 1], from = b.top + b.run, to = s.top; if (y >= to) return i; if (y > from) return i - 1 + (y - from) / (to - from); }
    return 0;
  }
  function paint() {
    var y = scrollY, w = where(y), near = Math.round(w);
    places.forEach(function (s, i) {
      if (Math.abs(i - w) >= 1) { if (s.shown !== false) { s.shown = false; s.inner.style.visibility = "hidden"; } return; }
      if (s.shown !== true) { s.shown = true; s.inner.style.visibility = ""; }
      var p = still ? 1 : s.run ? clamp((y - s.top) / s.run) : 1, off = w - i; // off: -1 coming, 0 here, 1 gone
      if (!still) { s.inner.style.setProperty("--off", off.toFixed(4)); s.inner.style.setProperty("--in", (1 - Math.min(1, Math.abs(off) * 1.7)).toFixed(4)); }
      if (s.p !== p) { s.p = p; steps[s.id].forEach(function (f) { f(p); }); if (s.cells) s.cells.forEach(function (c, k) { c.classList.toggle("on", p >= (k + .6) / s.cells.length); }); }
    });
    var s = places[near], t = s.dataset.tone, q = tryBox.getBoundingClientRect(); if (q.top < VH * .6 && q.bottom > VH * .5) t = "light";
    if (t !== tone) D.body.dataset.tone = tone = t;
    var top = q.top < 36 && q.bottom > 36 ? "light" : t; // the line at the top reads against what is right behind it
    if (top !== bar.dataset.tone) bar.dataset.tone = top;
    if (s !== here) { if (here && here.link) here.link.removeAttribute("aria-current"); if (s.link) s.link.setAttribute("aria-current", "true"); here = s; }
    return w;
  }
  var tryBox = D.getElementById("try"), bar = D.querySelector(".bar"), slow = 0, seen = 0, last = 0, t0 = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    if (D.hidden) { last = 0; return; }
    var gap = last ? now - last : 16; last = now;
    var w = paint(), time = (now - t0) / 1000;
    look[0] += (aim[0] - look[0]) * .05; look[1] += (aim[1] - look[1]) * .05;
    if (world) world.draw(w, time, look);
    if (w > .4 && w < 1.6) speak(time);
    // Two seconds of slow frames: a lighter picture.
    if (world && gap < 250) { seen++; if (gap > 26) slow++; if (seen >= 90) { if (slow > 40) world.ease(); seen = slow = 0; } }
  }
  if (phone) small(); else {
  measure(); addEventListener("resize", measure); addEventListener("load", measure);
  if (D.fonts && D.fonts.ready) D.fonts.ready.then(measure);
  if (matchMedia("(hover: hover)").matches) addEventListener("pointermove", function (e) { aim = [e.clientX / innerWidth * 2 - 1, e.clientY / innerHeight * 2 - 1]; }, { passive: true });
  if (still) { paint(); speak(1); addEventListener("scroll", paint, { passive: true }); places.forEach(function (s) { s.inner.style.visibility = ""; s.shown = true; steps[s.id].forEach(function (f) { f(1); }); }); }
  else requestAnimationFrame(frame);
  }
  matchMedia("(max-width: 900px), (max-height: 500px)").addEventListener("change", function () { location.reload(); });

  // ---------- phones: a short page. Nothing hangs on scrolling; the four parts stand side by
  // side under tabs, and a screen plays once when it comes into view. ----------
  function small() {
    var reel = D.getElementById("reel"), tabs = D.getElementById("tabs"), parts = all(".place", reel), runs = {}, active = -1, inView = false, sheet = D.getElementById("results");
    var LONG = { listening: 11000, reading: 10000, writing: 8000, speaking: 8000, results: 1600 };
    function still0() { if (world) world.draw(0, 6, [0, 0]); }
    still0(); addEventListener("resize", still0);
    function set(s, p) { steps[s.id].forEach(function (f) { f(p); }); }
    function play(s) {
      if (runs[s.id]) return; runs[s.id] = 1;
      if (still) return;
      var t = 0, was = 0;
      requestAnimationFrame(function tick(now) {
        t += was ? Math.min(100, now - was) : 0; was = now; // a tab in the background just waits
        var p = Math.min(1, t / LONG[s.id]); set(s, p); if (s.id === "listening") speak(now / 1000);
        if (p < 1) requestAnimationFrame(tick);
      });
    }
    parts.concat(sheet).forEach(function (s) { set(s, still ? 1 : 0); }); speak(1);
    parts.forEach(function (s, i) {
      var b = D.createElement("button"); b.type = "button"; b.textContent = NAMES[s.id]; tabs.appendChild(b);
      b.onclick = function () { reel.scrollTo({ left: s.offsetLeft - reel.offsetLeft - (reel.clientWidth - s.offsetWidth) / 2, behavior: still ? "auto" : "smooth" }); };
    });
    function where() {
      var mid = reel.scrollLeft + reel.clientWidth / 2, best = 0, far = 1e9;
      parts.forEach(function (s, i) { var d = Math.abs(s.offsetLeft - reel.offsetLeft + s.offsetWidth / 2 - mid); if (d < far) { far = d; best = i; } });
      if (best !== active) { active = best; all("button", tabs).forEach(function (b, i) { if (i === best) b.setAttribute("aria-current", "true"); else b.removeAttribute("aria-current"); }); }
      if (inView) play(parts[active]);
    }
    where(); reel.addEventListener("scroll", where, { passive: true });
    var watch = function (e, share, f) { new IntersectionObserver(function (l) { f(l[l.length - 1].isIntersecting); }, { threshold: share }).observe(e); };
    watch(reel, .55, function (on) { inView = on; if (on) where(); });
    watch(sheet.querySelector(".sample"), .4, function (on) { if (on) play(sheet); });
    // The button at the thumb, whenever no other register button is on the screen.
    var dock = D.getElementById("dock"), open = {};
    [D.querySelector("#start .btn"), D.querySelector("#book .acts")].forEach(function (e, i) { open[i] = true; watch(e, 0, function (on) { open[i] = on; dock.hidden = open[0] || open[1]; }); });
  }

  // ---------- one question to try ----------
  D.getElementById("q").addEventListener("change", function (e) {
    var right = e.target.value === "f", say = D.getElementById("q-say");
    all("#q label").forEach(function (l) { l.className = l.contains(e.target) ? right ? "right" : "wrong" : ""; });
    say.textContent = right ? "Right. A loose cable sings a lower note, so the notes are not all the same." : e.target.value === "t" ? "Not this time. The text says a loose cable sings a lower note." : "Not this time. The text does speak about this: a loose cable sings a lower note.";
    say.className = right ? "right" : "wrong";
  });

  // ---------- the next test, live ----------
  Account.info.then(function (i) {
    var t = i && i.test, box = D.getElementById("sessions");
    if (i && i.user) return location.replace("/register"); // this page is for people without an account
    if (!t) return;
    var date = (t.weekday ? t.weekday + ", " : "") + t.date, left = t.sessions.reduce(function (n, s) { return n + s.left; }, 0);
    if (t.closed || !t.date) {
      D.getElementById("book-h").textContent = "The next date is coming";
      D.getElementById("book-p").textContent = "Registration is closed right now. Open our Telegram bot and you will hear about the next test first.";
      return measure();
    }
    var dw = D.getElementById("dock-when"), db = D.createElement("b"); db.textContent = date; dw.textContent = t.sessions.length ? left ? left + (left === 1 ? " seat" : " seats") + " left" : "All seats are taken" : "The next mock test"; dw.insertBefore(db, dw.firstChild);
    var when = D.querySelector("[data-when]"); when.hidden = false; when.textContent = "Next test: " + date + (t.sessions.length ? left ? ", " + left + (left === 1 ? " seat" : " seats") + " left" : ", all seats are taken" : "");
    D.getElementById("book-h").textContent = "Take a seat on " + date;
    t.sessions.forEach(function (s) {
      var d = D.createElement("a"), b = D.createElement("b"), p = D.createElement("span"), g = D.createElement("em"); d.href = "/register"; b.textContent = s.label + "–" + s.end; p.textContent = s.left ? s.left + (s.left === 1 ? " seat left" : " seats left") : "Full";
      for (var k = 0; k < Math.min(60, s.seats); k++) { var x = D.createElement("i"); if (k >= s.seats - s.left) x.className = "free"; g.appendChild(x); }
      [b, p, g].forEach(function (e) { d.appendChild(e); }); box.appendChild(d);
    });
    measure();
  });
  document.addEventListener("account-in", function () { location.href = "/register"; });
  window.__home = { where: function () { return where(scrollY); } };
})();
