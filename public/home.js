// The landing page. What moves on it are short films (public/films, recorded by films/record.mjs):
// each starts when it is on the screen and runs at its own pace, however fast the page is scrolled.
(function () {
  "use strict";
  var D = document, all = function (s, r) { return Array.prototype.slice.call((r || D).querySelectorAll(s)); };
  var phone = D.documentElement.classList.contains("phone"), still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  var thrifty = navigator.connection && navigator.connection.saveData, auto = !still && !thrifty; // no film starts by itself for these people
  var places = all(".place"), bar = D.querySelector(".bar"), rail = D.getElementById("rail"), start = D.getElementById("start");
  var watch = function (e, o, f) { new IntersectionObserver(function (l) { f(l[l.length - 1].isIntersecting); }, o).observe(e); };

  // ---------- the films ----------
  var films = all(".film").map(function (box) {
    var name = box.dataset.film, v = box.querySelector("video"), hush = box.querySelector(".hush"), beats = all("button", box.nextElementSibling), from = beats.map(function (b) { return +b.dataset.at; });
    var me = { box: box, beat: -1 }, loading = null, seen = false, stop = 0;
    beats.forEach(function (b) { b.insertAdjacentHTML("afterbegin", "<i></i>"); });
    // Fetched whole: the server gives no pieces of a file, and without those an iPhone refuses to play it.
    me.load = function () { return loading = loading || fetch("/films/" + name + (phone ? "-phone" : "-pc") + ".mp4").then(function (r) { if (!r.ok) throw 0; return r.blob(); }).then(function (b) { v.src = URL.createObjectURL(new Blob([b], { type: "video/mp4" })); hush.hidden = false; }).catch(function () { loading = null; throw 0; }); };
    function face() { var on = !v.paused; hush.className = "hush" + (on ? " on" : ""); hush.setAttribute("aria-label", on ? "Pause the film" : "Play the film"); }
    function tick() {
      var t = v.currentTime, n = from.length - 1; while (n > 0 && t < from[n]) n--;
      beats.forEach(function (b, i) { b.firstChild.style.transform = "scaleX(" + Math.max(0, Math.min(1, (t - from[i]) / ((from[i + 1] || v.duration || 1e9) - from[i]))).toFixed(3) + ")"; });
      if (n !== me.beat) { me.beat = n; beats.forEach(function (b, i) { if (i === n) b.setAttribute("aria-current", "true"); else b.removeAttribute("aria-current"); }); if (me.cells) me.cells.forEach(function (c, i) { c.classList.toggle("on", i <= n); }); }
      if (!v.paused) requestAnimationFrame(tick);
    }
    function play(at) { return me.load().then(function () { if (!seen) return; if (at !== undefined) v.currentTime = at; box.classList.add("rolling"); return v.play(); }).catch(function () {}).then(face); }
    v.addEventListener("play", function () { face(); tick(); }); v.addEventListener("pause", face);
    function press() { if (v.paused) play(); else v.pause(); }
    hush.onclick = press; v.onclick = press;
    beats.forEach(function (b, i) { b.onclick = function () { clearTimeout(stop); seen = true; play(from[i]); }; });
    if (!auto) hush.hidden = false; beats[0].setAttribute("aria-current", "true"); face();
    watch(box, { threshold: .55 }, function (on) {
      if (on === seen) return; seen = on; clearTimeout(stop);
      if (!on) { v.pause(); return; }
      // A film that only flies past is not fetched: it would hold up the one the person stops at.
      if (auto) stop = setTimeout(function () { if (v.paused) play(0).then(function () { var next = films[films.indexOf(me) + 1]; if (next && seen) next.load().catch(function () {}); }); }, 200);
    });
    return me;
  });

  // The first film is fetched as soon as the page itself has arrived; on a phone, only when it is reached.
  if (auto && !phone) addEventListener("load", function () { films[0].load().catch(function () {}); });

  // ---------- the bar at the bottom, like the question bar of the test ----------
  var NAMES = { listening: "Listening", reading: "Reading", writing: "Writing", speaking: "Speaking", results: "Results", book: "Your seat" };
  if (!phone) {
    places.forEach(function (s) {
      if (!NAMES[s.id]) return;
      var a = D.createElement("a"), b = D.createElement("b"), g = D.createElement("span"), film = films.filter(function (f) { return s.contains(f.box); })[0], n = film ? all(".beats li", s).length : 1;
      a.href = "#" + s.id; b.textContent = NAMES[s.id]; a.appendChild(b); while (n--) g.appendChild(D.createElement("i")); a.appendChild(g); rail.appendChild(a); s.link = a;
      if (film) film.cells = all("i", g); else s.cells = all("i", g);
      a.onclick = function (e) { e.preventDefault(); scrollTo({ top: s.offsetTop, behavior: still ? "auto" : "smooth" }); history.replaceState(null, "", "#" + s.id); };
    });
    var bands = all("main section"), here = null, due = false;
    var under = function (y) { for (var i = bands.length - 1; i > 0; i--) if (y >= bands[i].offsetTop) return bands[i]; return bands[0]; };
    var paint = function () {
      due = false; var y = scrollY, H = innerHeight, s = under(y + H / 2);
      bar.dataset.tone = under(y + 34).dataset.tone; bar.classList.toggle("over", y > 24); rail.dataset.tone = under(y + H - 38).dataset.tone;
      if (s !== here) { if (here && here.link) here.link.removeAttribute("aria-current"); if (s.link) s.link.setAttribute("aria-current", "true"); if (s.cells) s.cells[0].classList.add("on"); here = s; }
    };
    var ask = function () { if (!due) { due = true; requestAnimationFrame(paint); } };
    addEventListener("scroll", ask, { passive: true }); addEventListener("resize", ask); paint();
    // The answer sheet behind the title is drawn live, and only while it can be seen.
    var w = D.createElement("script"); w.src = "/world.js"; w.onload = sheet; D.body.appendChild(w);
  } else small();
  function sheet() {
    var world = World.start(D.getElementById("world")), look = [0, 0], aim = [0, 0], on = false, last = 0, slow = 0, n = 0, t0 = performance.now(); if (!world) return;
    if (still) { var once = function () { world.draw(0, 6, look); }; once(); addEventListener("resize", once); return; }
    if (matchMedia("(hover: hover)").matches) addEventListener("pointermove", function (e) { aim = [e.clientX / innerWidth * 2 - 1, e.clientY / innerHeight * 2 - 1]; }, { passive: true });
    function frame(now) {
      if (!on) return; requestAnimationFrame(frame);
      var gap = last ? now - last : 16; last = now; look[0] += (aim[0] - look[0]) * .05; look[1] += (aim[1] - look[1]) * .05;
      world.draw(0, (now - t0) / 1000, look);
      // Two seconds of slow pictures: a lighter one.
      if (gap < 250) { n++; if (gap > 26) slow++; if (n >= 90) { if (slow > 40) world.ease(); n = slow = 0; } }
    }
    watch(start, {}, function (yes) { if (yes && !on) { on = true; last = 0; requestAnimationFrame(frame); } else if (!yes) on = false; });
  }
  matchMedia("(max-width: 900px), (max-height: 500px)").addEventListener("change", function () { location.reload(); });

  // ---------- phones: the four parts stand side by side under tabs ----------
  function small() {
    var reel = D.getElementById("reel"), tabs = D.getElementById("tabs"), parts = all(".place", reel), active = -1;
    parts.forEach(function (s) {
      var b = D.createElement("button"); b.type = "button"; b.textContent = NAMES[s.id]; tabs.appendChild(b);
      b.onclick = function () { reel.scrollTo({ left: s.offsetLeft - reel.offsetLeft - (reel.clientWidth - s.offsetWidth) / 2, behavior: still ? "auto" : "smooth" }); };
    });
    function where() {
      var mid = reel.scrollLeft + reel.clientWidth / 2, best = 0, far = 1e9;
      parts.forEach(function (s, i) { var d = Math.abs(s.offsetLeft - reel.offsetLeft + s.offsetWidth / 2 - mid); if (d < far) { far = d; best = i; } });
      if (best !== active) { active = best; all("button", tabs).forEach(function (b, i) { if (i === best) b.setAttribute("aria-current", "true"); else b.removeAttribute("aria-current"); }); }
    }
    where(); reel.addEventListener("scroll", where, { passive: true });
    // The button at the thumb, whenever no other register button is on the screen.
    var dock = D.getElementById("dock"), open = {};
    [D.querySelector("#start .btn"), D.querySelector("#book .acts")].forEach(function (e, i) { open[i] = true; watch(e, {}, function (on) { open[i] = on; dock.hidden = open[0] || open[1]; }); });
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
      return;
    }
    var dw = D.getElementById("dock-when"), db = D.createElement("b"); db.textContent = date; dw.textContent = t.sessions.length ? left ? left + (left === 1 ? " seat" : " seats") + " left" : "All seats are taken" : "The next mock test"; dw.insertBefore(db, dw.firstChild);
    var when = D.querySelector("[data-when]"); when.hidden = false; when.textContent = "Next test: " + date + (t.sessions.length ? left ? ", " + left + (left === 1 ? " seat" : " seats") + " left" : ", all seats are taken" : "");
    D.getElementById("book-h").textContent = "Take a seat on " + date;
    t.sessions.forEach(function (s) {
      var d = D.createElement("a"), b = D.createElement("b"), p = D.createElement("span"), g = D.createElement("em"); d.href = "/register"; b.textContent = s.label + "–" + s.end; p.textContent = s.left ? s.left + (s.left === 1 ? " seat left" : " seats left") : "Full";
      for (var k = 0; k < Math.min(60, s.seats); k++) { var x = D.createElement("i"); if (k >= s.seats - s.left) x.className = "free"; g.appendChild(x); }
      [b, p, g].forEach(function (e) { d.appendChild(e); }); box.appendChild(d);
    });
  });
  document.addEventListener("account-in", function () { location.href = "/register"; });
})();
