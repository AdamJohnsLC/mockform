// The screens of the films, as a function of time: Stage.at(p) shows the moment p (0 to 1).
(function () {
  "use strict";
  var D = document, all = function (s, r) { return Array.prototype.slice.call((r || D).querySelectorAll(s)); }, places = all("section");
  var clamp = function (x) { return x < 0 ? 0 : x > 1 ? 1 : x; }, seg = function (p, a, b) { return clamp((p - a) / (b - a)); }, ease = function (t) { return t * t * (3 - 2 * t); };
  var two = function (n) { return (n < 10 ? "0" : "") + n; }, clock = function (s, long) { return (long ? two(Math.floor(s / 60)) : Math.floor(s / 60)) + ":" + two(Math.floor(s % 60)); };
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
      body.style.setProperty("--w", (D.documentElement.className === "phone" ? 42 : 46) + 12 * ease(seg(p, .1, .24)) + "%");
      hl.style.setProperty("--h", seg(p, .32, .5) * 100 + "%");
      pc.classList.toggle("asked", p > .5 && p < .6); pc.classList.toggle("noting", p >= .6 && p < .82); pc.classList.toggle("noted", p >= .6);
      var i = 0; while (i < keys.length - 2 && p > keys[i + 1].p) i++;
      var a = spot(keys[i]), b = spot(keys[i + 1]), t = ease(seg(p, keys[i].p, keys[i + 1].p));
      cur.style.transform = "translate(" + (a[0] + (b[0] - a[0]) * t).toFixed(1) + "px," + (a[1] + (b[1] - a[1]) * t).toFixed(1) + "px)";
    });
  })();
  // Writing: the words are counted from what is really on the page.
  (function () { var e = D.querySelector("#writing [data-type]"), wc = D.getElementById("wc"); steps.writing.push(function () { wc.textContent = e.textContent.trim() ? e.textContent.trim().split(/\s+/).length : 0; }); })();
  // Listening: the voice in the recording.
  var voice = D.getElementById("voice"), vx = voice.getContext("2d");
  function speak(time) {
    vx.clearRect(0, 0, 600, 60); vx.fillStyle = "#1f5fbf";
    for (var i = 0; i < 75; i++) { var h = 3 + 46 * Math.pow(Math.abs(Math.sin(i * .37 + time * 2.1) * Math.sin(i * .11 - time * 1.3)), 1.5) * (.55 + .45 * Math.sin(i * 1.9 + time * 5)); vx.fillRect(i * 8, 30 - h / 2, 4, h); }
  }

  var scene = D.documentElement.dataset.scene, world = scene === "speaking" ? World.start(D.getElementById("world")) : null;
  window.Stage = {
    at: function (p, time, dt) {
      steps[scene].forEach(function (f) { f(p); }); if (scene === "listening") speak(time);
      if (world) world.draw(4, time + 3, [0, 0]);
      // Whatever glides or blinks by itself moves on by exactly one picture.
      D.getAnimations().forEach(function (a) { a.pause(); a.currentTime = (a.currentTime || 0) + dt; var e = a.effect.getComputedTiming().endTime; if (a.currentTime >= e) a.finish(); });
    }
  };
})();
