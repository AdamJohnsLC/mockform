// Signing in through the Telegram bot, for every page of the site. The Telegram tab is opened
// from here, so it can be closed from here once the person is back.
var Account = (function () {
  var tab = null, start = null, startedAt = 0, timer = null, box = null, next = "", busy = false;
  var wire = "BroadcastChannel" in window ? new BroadcastChannel("mock-account") : null;
  var api = {};
  // A small mark in this browser: the front page then opens the person's own page at once.
  function remember(yes, teacher) {
    try {
      if (yes) localStorage.setItem("mf-in", "1"); else localStorage.removeItem("mf-in");
      if (teacher) localStorage.setItem("mf-t", "1"); else if (teacher === false || !yes) localStorage.removeItem("mf-t");
    } catch (e) {}
    Array.prototype.forEach.call(document.querySelectorAll("a.mark"), function (a) { a.setAttribute("href", window.TgWindow ? "/mini" : teacher ? "/teacher" : yes ? "/register" : "/"); });
  }

  // Signed out, perhaps on a shared computer: the seat and the half-filled form go too.
  function forget() { try { localStorage.removeItem("mock_reg"); localStorage.removeItem("mock_draft_v1"); } catch (e) {} }

  function ask(op, body) {
    var o = body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {};
    if (window.TgWindow) (o.headers = o.headers || {})["X-Telegram-Init-Data"] = TgWindow.data;
    return fetch("/api/account/" + op, o).then(function (r) { return r.json(); }, function () { return { ok: false, error: "OFFLINE" }; });
  }
  function make(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

  // ---- the Telegram tab ----
  function openTelegram(url) {
    closeTelegram();
    tab = window.open(url, "_blank");
    return !tab; // a blocked window: let the link open by itself
  }
  function closeTelegram() { try { if (tab && !tab.closed) tab.close(); } catch (e) {} tab = null; }

  if (wire) wire.onmessage = function (e) {
    if (e.data !== "in") return;
    closeTelegram();
    if (box) return done();
    document.dispatchEvent(new CustomEvent("account-in"));
  };
  // Back by hand, without the button in the bot: look at once.
  document.addEventListener("visibilitychange", function () { if (!document.hidden && box) look(); });

  // ---- the window ----
  function done() {
    stop(); closeTelegram(); remember(true);
    box.classList.add("in"); say("You are signed in");
    setTimeout(function () { if (next && next !== location.pathname) location.href = next; else location.reload(); }, 650);
  }
  function stop() { clearInterval(timer); timer = null; }
  function say(t) { box.querySelector(".acc-say").textContent = t; }
  function look() {
    if (!start || busy) return;
    busy = true;
    ask("wait?id=" + start.id).then(function (r) {
      busy = false;
      if (!box) return;
      if (r.stage === "asked") { box.setAttribute("data-at", "asked"); say("The bot has answered. Press “Back to the website” there."); }
      else if (r.stage === "gone") fresh();
      else if (r.stage === "done") ask("info").then(function (i) {
        if (!box) return;
        if (i.user) return done();
        stop(); say("You signed in on another device or in another browser. For this one, send /login to the bot and type the code below.");
      });
    });
  }
  function fresh() {
    return ask("start", { next: next || "/me" }).then(function (r) {
      if (!box) return;
      start = r.ok ? r : null; startedAt = Date.now();
      var a = box.querySelector(".acc-go");
      if (start) a.href = start.link; else say("The sign-in could not be prepared. Check your internet and open this window again.");
      a.classList.toggle("off", !start);
    });
  }
  function close() { if (!box) return; stop(); var b = box; box = null; b.close(); b.remove(); }

  function signIn(to) {
    if (box || window.TgWindow) return; // in Telegram's window everybody is signed in already
    next = to || "";
    box = make("dialog", "acc"); box.setAttribute("aria-labelledby", "acc-h");
    var card = make("div", "acc-card"), h = make("h2", "", to === "/register" ? "Continue with Telegram" : "Sign in with Telegram"); h.id = "acc-h";
    var x = make("button", "acc-x", "Close"); x.type = "button"; x.onclick = close;
    var steps = make("ol", "acc-steps");
    ["Open our bot", "Press Start", "Press “Back to the website”"].forEach(function (t) { steps.appendChild(make("li", "", t)); });
    var go = make("a", "acc-go off", "Open Telegram"); go.target = "_blank"; go.href = "#";
    go.onclick = function (e) {
      if (!start) { e.preventDefault(); return; }
      if (Date.now() - startedAt > 8 * 60000) { e.preventDefault(); say("Preparing a new link…"); return fresh().then(function () { say("Ready. Press Open Telegram again."); }); }
      if (!openTelegram(start.link)) e.preventDefault();
      box.setAttribute("data-at", "open"); say("Waiting for you in Telegram…");
      stop(); timer = setInterval(look, 2000);
    };
    var form = make("form", "acc-code"), lab = make("label", "", "Telegram is on another device? Send /login to @ajmockbot and type the code"), input = make("input"), ok = make("button", "", "Sign in");
    input.id = "acc-in"; lab.htmlFor = "acc-in"; input.inputMode = "numeric"; input.autocomplete = "one-time-code"; input.maxLength = 9; input.placeholder = "0000 0000";
    input.oninput = function () { var d = input.value.replace(/\D/g, "").slice(0, 8); input.value = d.length > 4 ? d.slice(0, 4) + " " + d.slice(4) : d; };
    form.onsubmit = function (e) {
      e.preventDefault();
      if (input.value.replace(/\D/g, "").length !== 8) return say("The code has 8 digits.");
      ok.disabled = true;
      ask("enter", { code: input.value }).then(function (r) {
        ok.disabled = false;
        if (r.ok) { if (wire) wire.postMessage("in"); return done(); }
        say(r.error === "TOO_MANY" ? "Too many tries. Please wait 15 minutes." : r.error === "OFFLINE" ? "No internet connection." : "This code does not work. Send /login to the bot for a new one.");
      });
    };
    [lab, input, ok].forEach(function (e) { form.appendChild(e); });
    var note = make("p", "acc-say"); note.setAttribute("role", "status");
    [x, h, steps, go, note, form].forEach(function (e) { card.appendChild(e); });
    box.appendChild(card);
    box.addEventListener("cancel", function (e) { e.preventDefault(); close(); });
    box.addEventListener("click", function (e) { if (e.target === box) close(); });
    document.body.appendChild(box); box.showModal();
    fresh();
  }

  api.info = ask("info");
  api.info.then(function (i) { if (i.ok) remember(!!i.user, !!(i.user && i.user.teacher)); });
  api.ask = function (op, body) { return ask(op, body).then(function (r) { if (r.ok && (op === "out" || op === "remove")) { remember(false); forget(); } return r; }); };
  api.signIn = signIn; api.openTelegram = openTelegram; api.closeTelegram = closeTelegram;
  api.tell = function () { if (wire) wire.postMessage("in"); };
  // Buttons and links anywhere: data-signin="/me", data-telegram.
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("[data-signin]"), t = e.target.closest && e.target.closest("a[data-telegram]");
    if (t) { if (!openTelegram(t.href)) e.preventDefault(); return; }
    if (!b) return;
    e.preventDefault();
    var to = b.getAttribute("data-signin");
    api.info.then(function (i) { if (i.user && to) location.href = to; else signIn(to); });
  });
  return api;
})();
