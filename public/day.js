// "Your test day": the picture beside the form. It is a real timeline: every session and the
// speaking time stand where they are in the day, and it is drawn as the candidate chooses.
// It stays on the page while the steps change, so things move instead of being replaced.
// Also here: the step line, the headline, and patching the page instead of rewriting it.
// Loaded before app.js; uses its state (step, form, SLOTS, ...) when called.

// ---------- patching ----------
// Makes `from` look like `to`, touching only what differs. What a person is typing in stays.
function morph(from, to) {
  if (from.nodeType === 3) {
    if (from.data !== to.data) from.data = to.data;
    return;
  }
  if (from.nodeType !== 1) return;
  var i, a, busy = from === document.activeElement;
  for (i = from.attributes.length - 1; i >= 0; i--) {
    a = from.attributes[i].name;
    if (to.hasAttribute(a) || (a === "open" && from.tagName === "DETAILS")) continue;
    // Set by makeCardsAccessible, not in the html: without its tab stop a card loses the focus.
    if (from.__kbdActivate && to.hasAttribute("onclick") && /^(role|tabindex|aria-)/.test(a)) continue;
    from.removeAttribute(a);
  }
  for (i = 0; i < to.attributes.length; i++) {
    a = to.attributes[i];
    if (from.getAttribute(a.name) !== a.value) from.setAttribute(a.name, a.value);
  }
  if (from.tagName === "TEXTAREA") {
    if (!busy) from.value = to.textContent;
    return;
  }
  if (from.tagName === "INPUT") {
    if (!busy) from.value = to.getAttribute("value") || "";
    from.checked = to.hasAttribute("checked");
    return;
  }
  morphChildren(from, to);
  if (from.tagName === "SELECT") from.value = to.value;
}
function sameNode(a, b) {
  if (a.nodeType !== b.nodeType) return false;
  if (a.nodeType !== 1) return true;
  return a.tagName === b.tagName && a.id === b.id && a.getAttribute("data-key") === b.getAttribute("data-key");
}
function morphChildren(from, to) {
  var keyed = {}, n, next, at = from.firstChild, want = to.firstChild;
  for (n = from.firstChild; n; n = n.nextSibling) if (n.nodeType === 1 && n.getAttribute("data-key")) keyed[n.getAttribute("data-key")] = n;
  var hadKeys = Object.keys(keyed).length > 0;
  while (want) {
    next = want.nextSibling;
    var key = want.nodeType === 1 && want.getAttribute("data-key"), old = key && keyed[key];
    if (old && old !== at && sameNode(old, want)) { from.insertBefore(old, at); at = old; }
    if (at && sameNode(at, want)) {
      n = at.nextSibling;
      morph(at, want);
      at = n;
    } else {
      if (key && hadKeys) want.classList.add("arrive"); // new in a list that was already on screen
      from.insertBefore(want, at);
      // A keyed neighbour may still be needed further down; anything else is replaced.
      if (at && !(at.nodeType === 1 && at.getAttribute("data-key"))) { n = at.nextSibling; at.remove(); at = n; }
    }
    want = next;
  }
  while (at) { n = at.nextSibling; at.remove(); at = n; }
}

// Puts the html of a screen on the page: patched in place, or as a new screen that moves in.
var shownScreen = "";
var STEP_ORDER = [1, 5, 6, 2, 3, 4, 7];
function showScreen(el, html, screen) {
  var box = el.firstElementChild;
  if (screen === shownScreen && box && box.classList.contains("screen")) {
    var t = document.createElement("template");
    t.innerHTML = html;
    morphChildren(box, t.content);
    return false;
  }
  var was = STEP_ORDER.indexOf(Number(shownScreen)), now = STEP_ORDER.indexOf(Number(screen));
  el.innerHTML = '<div class="screen' + (was > now && now !== -1 ? " back" : "") + '">' + html + "</div>";
  if (shownScreen) {
    window.scrollTo(0, 0);
    var first = document.getElementById("app-title");
    if (first && step !== 99) first.focus({ preventScroll: true }); // a screen reader hears where it is
  }
  shownScreen = screen;
  return true;
}

// ---------- the day ----------
var peek = null; // {slot} or {speak}: what the pointer is over

function dayDate() {
  return testDate ? testDate.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }) : "";
}
function daysToTest() {
  if (!testDate) return null;
  var a = new Date(), b = new Date(testDate);
  a.setHours(0, 0, 0, 0); b.setHours(0, 0, 0, 0);
  return Math.round((b - a) / 86400000);
}
function daysText() {
  var n = daysToTest();
  return n === null || n < 0 ? "" : n === 0 ? "today" : n === 1 ? "tomorrow" : "in " + n + " days";
}

function dayChoice() {
  var c = { slot: form.slot, speak: form.speak }, reg = getRegistration();
  if (reg && (step === 3 || step === 4 || step === 7)) {
    var label = plainTime(reg.mainTime || reg.slotLabel);
    if (reg.noSeat === "session") return { slot: null, speak: null };
    var s = SLOTS.find(function (x) { return x.id === reg.slotId || x.label === label; });
    c = { slot: s ? s.id : null, speak: plainTime(reg.speakTime) || null };
    if (step === 4 && newSlotChoice) c = { slot: newSlotChoice, speak: null };
    if (step === 7 && moveTo) c = { slot: moveTo, speak: null };
    if (step === 7 && newSpeakChoice) c.speak = newSpeakChoice;
  }
  if (step === 1) c.speak = null;
  if (peek && peek.slot && (step === 1 || step === 4)) c = { slot: peek.slot, speak: null, soft: peek.slot !== c.slot };
  if (peek && peek.speak && (step === 6 || step === 7)) { c.softSpeak = peek.speak !== c.speak; c.speak = peek.speak; }
  return c;
}

function dayRange() {
  var from = 1440, to = 0;
  SLOTS.forEach(function (s) {
    var a = toMin(s.label);
    from = Math.min(from, a - 15);
    to = Math.max(to, a + (Number(s.mainDuration) || MAIN_DURATION_DEFAULT));
  });
  buildSpeakingGrid(SLOTS, dayConfig).forEach(function (g) {
    if (g.capacity <= 0) return;
    from = Math.min(from, toMin(g.label));
    to = Math.max(to, toMin(g.label) + 15);
  });
  return { from: from, to: Math.ceil(to / 60) * 60 };
}

function dayHTML() {
  if (registrationMode === "regular" || !SLOTS.length) return "";
  var r = dayRange(), span = r.to - r.from, c = dayChoice(), html = "", lanes = [], m, now = new Date();
  var at = function (from, size) { return "--a:" + ((from - r.from) / span).toFixed(4) + ";--b:" + (size / span).toFixed(4); };
  for (m = Math.ceil(r.from / 60) * 60; m <= r.to; m += 60) {
    html += '<span class="day-hour" style="' + at(m, 0) + ";--n:" + Math.floor((m - r.from) / 60) + '">' + Math.floor(m / 60) + "<i>:00</i></span>";
  }
  SLOTS.slice().sort(function (a, b) { return toMin(a.label) - toMin(b.label); }).forEach(function (s, i) {
    var start = toMin(s.label), len = Number(s.mainDuration) || MAIN_DURATION_DEFAULT, lane = 0;
    while (lanes[lane] > start) lane++; // sessions at the same time stand side by side
    lanes[lane] = start + len;
    var full = isMSSession(s.id), parts = full ? [["Listening", 30], ["Reading", 60], ["Writing", 60]] : [["Listening", 30], ["Reading", 60]];
    var state = c.slot === s.id ? (c.soft ? " soft" : " on") : c.slot ? (step === 1 || step === 4 ? " off" : " off gone") : "";
    html += '<div class="day-test' + state + '" data-key="' + esc(s.id) + '" style="' + at(start, len) + ";--lane:" + lane + ";--n:" + i + '">' +
      '<span class="day-when">' + esc(s.label) + " to " + toHHMM(start + len) + "</span>" +
      parts.map(function (p, k) { return '<span class="day-part" style="flex:' + p[1] + ";--k:" + k + '">' + p[0] + "</span>"; }).join("") + "</div>";
  });
  html = html.replace(/--lane:/g, "--lanes:" + lanes.length + ";--lane:");
  var spk = c.speak ? toMin(c.speak) : null;
  // Always there, so it can travel: without a time it waits, unseen, at the end of the test.
  var own = SLOTS.find(function (s) { return s.id === c.slot; }), rest = own ? toMin(own.label) + (Number(own.mainDuration) || MAIN_DURATION_DEFAULT) : r.to - 15;
  html += '<div class="day-speak' + (spk === null ? " none" : c.softSpeak ? " soft" : "") + '" data-key="speak" style="' + at(spk === null ? rest : spk, 15) + '"><span>Speaking</span> <b>' + esc(c.speak || "") + "</b></div>";
  var min = now.getHours() * 60 + now.getMinutes();
  if (daysToTest() === 0 && min >= r.from && min <= r.to) html += '<div class="day-now" data-key="now" style="' + at(min, 0) + '"><span>Now</span></div>';
  return html;
}

function headline() {
  var reg = getRegistration();
  if (step === 20) return ["Your results", ""];
  if (step === 10) return ["A new test is open", "Your details are kept. Choose a time for this test."];
  if (step === 3 && reg) {
    if (reg.expired === true) return ["Your seat was released", reg.confirmed === true ? "" : "It was not confirmed in time."];
    if (reg.noSeat === "session") return ["Your session was cancelled", "We are sorry for this."];
    if (reg.confirmed !== true) return ["One tap left", "Your seat is held. Confirm it in Telegram to keep it."];
    if (lacksSpeaking(reg)) return ["One thing is missing", "Your seat is safe, but you have no speaking time yet."];
    var n = daysToTest();
    return [n === 0 ? "Your test is today" : dayDate() ? "See you on " + dayDate() : "You are registered", "Come 10 minutes early and bring your ID."];
  }
  if (step === 4) return ["Choose another test time", "Your seat stays yours until the new one is saved."];
  if (step === 7) return [moveTo || lacksSpeaking(reg) ? "When will you speak?" : "Choose another speaking time", ""];
  if (isRegistrationClosed()) return ["Registration is closed", "The next test will open on this page."];
  if (needsTelegram() && [1, 2, 5, 6].indexOf(step) !== -1) return ["Register for the mock test", ""];
  if (step === 2) return ["Who is taking the test?", registrationMode === "regular" && !person ? "We will confirm your seat in Telegram." : ""];
  if (step === 6) return ["When will you speak?", "A 15-minute talk with a teacher, on the same day."];
  return ["Choose your test time", person ? "" : "It takes about two minutes. You confirm it in Telegram at the end."];
}

function updateSide() {
  var side = document.getElementById("side");
  if (!side || step === 99) return;
  var h = headline(), title = document.getElementById("app-title"), sub = document.getElementById("header-subtitle");
  if (title.textContent !== h[0]) {
    title.textContent = h[0];
    title.classList.remove("turn"); void title.offsetWidth; title.classList.add("turn");
  }
  sub.textContent = h[1];
  document.title = h[0] + " · Mock Test";
  var said = h[0].indexOf(dayDate()) !== -1; // the title names the day already
  document.getElementById("day-date").innerHTML = !dayDate() ? "" : said ? "<b>" + esc(daysText().replace(/^./, function (c) { return c.toUpperCase(); })) + "</b>" : "<b>" + esc(dayDate()) + "</b> " + esc(daysText());
  var day = document.getElementById("day"), t = document.createElement("template");
  t.innerHTML = dayHTML();
  day.hidden = !t.innerHTML;
  morphChildren(day, t.content);
}

// Pointing at a time shows it in the day before it is chosen.
document.addEventListener("pointerover", function (e) {
  if (e.pointerType === "touch") return;
  var c = e.target.closest && e.target.closest("[data-slot], [data-speak]"), next = null;
  if (c && c.hasAttribute("onclick")) next = c.dataset.slot ? { slot: c.dataset.slot } : { speak: c.dataset.speak };
  if (JSON.stringify(next) === JSON.stringify(peek)) return;
  peek = next;
  updateSide();
});
setInterval(function () { if (!document.hidden && daysToTest() === 0) updateSide(); }, 30000);

// ---------- the step line ----------
function updateSteps() {
  var el = document.getElementById("steps");
  if (!el) return;
  var reg = getRegistration(), show = [1, 2, 5, 6].indexOf(step) !== -1 && !isRegistrationClosed() || (step === 3 && !person && reg && reg.confirmed !== true && reg.expired !== true);
  if (needsTelegram()) show = false;
  el.hidden = !show;
  if (!show) return;
  var speaks = form.slot ? isMSSession(form.slot) : SLOTS.some(function (s) { return isMSSession(s.id); });
  if (step === 3) speaks = !!reg.speakTime;
  var names = registrationMode === "regular" ? ["Details", "Telegram"] : speaks ? ["Session", "Speaking", "Details", "Telegram"] : ["Session", "Details", "Telegram"];
  if (person) names.pop(); // connected already
  var now = step === 3 ? names.length - 1 : step === 1 ? 0 : step === 2 ? names.indexOf("Details") : 1;
  var t = document.createElement("template");
  t.innerHTML = names.map(function (n, i) {
    return '<li data-key="' + n + '" class="' + (i < now ? "done" : i === now ? "now" : "") + '"' + (i === now ? ' aria-current="step"' : "") + "><span>" + n + "</span></li>";
  }).join("");
  morphChildren(el, t.content);
}
