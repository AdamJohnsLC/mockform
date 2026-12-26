// The results page (/results). Three ways to use it:
//  - a candidate types their number and the phone they registered with
//  - the test computer opens it with the secret id of the test just finished (#t=...)
//  - the staff, signed in on the admin page in this tab, see everybody, live
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); }, page = $("page"), nav = $("nav"), sheet = $("sheet");
  var SKILLS = ["listening", "reading", "writing", "speaking"];
  var NAMES = { listening: "Listening", reading: "Reading", writing: "Writing", speaking: "Speaking", overall: "Overall" };
  // Correct answers needed for each band, as the tests are marked.
  var CUTS = {
    listening: [[39, 9], [37, 8.5], [35, 8], [32, 7.5], [30, 7], [26, 6.5], [23, 6], [18, 5.5], [16, 5], [13, 4.5], [11, 4], [8, 3.5], [6, 3], [4, 2.5], [2, 2], [1, 1]],
    reading: [[39, 9], [37, 8.5], [35, 8], [33, 7.5], [30, 7], [27, 6.5], [23, 6], [18, 5.5], [15, 5], [13, 4.5], [10, 4], [8, 3.5], [6, 3], [4, 2.5], [2, 2], [1, 1]]
  };
  var still = matchMedia("(prefers-reduced-motion: reduce)").matches, timer = 0, view = 0;
  var keep = {
    get: function (k) { try { return sessionStorage.getItem(k) || ""; } catch (e) { return ""; } },
    set: function (k, v) { try { if (v) sessionStorage.setItem(k, v); else sessionStorage.removeItem(k); } catch (e) {} }
  };

  function el(tag, props) {
    var e = document.createElement(tag), i, kid;
    for (var k in props || {}) {
      if (k === "class") e.className = props[k];
      else if (k in e) e[k] = props[k];
      else e.setAttribute(k, props[k]);
    }
    for (i = 2; i < arguments.length; i++) { kid = arguments[i]; if (kid !== null && kid !== undefined && kid !== "") e.append(kid); }
    return e;
  }
  function num(v) { var n = parseFloat(String(v || "").replace(",", ".")); return isFinite(n) ? n : null; }
  function band(n) { return n.toFixed(1); }
  function day(iso) { return iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) : ""; }
  function clock(iso) { return iso ? new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : ""; }
  function today(iso) { return !!iso && new Date(iso).toDateString() === new Date().toDateString(); }
  function key(r) { return r.cn + "|" + r.testId; }
  // Four marked skills give an overall band even before the teacher types it in.
  function overall(r) {
    var n = num(r.overall), all = SKILLS.map(function (s) { return num(r[s]); });
    if (n !== null) return n;
    return all.indexOf(null) === -1 ? Math.round(all.reduce(function (a, b) { return a + b; }) / 4 * 2) / 2 : null;
  }

  async function ask(path, body) {
    var o = { cache: "no-store", headers: { "Content-Type": "application/json" } };
    if (body) { o.method = "POST"; o.body = JSON.stringify(body); }
    try {
      var r = await fetch(path, o), d = await r.json();
      d.status = r.status;
      if (!r.ok && !d.error) d.error = "HTTP";
      return d;
    } catch (e) { return { error: "OFFLINE" }; }
  }
  // Back and Forward (keys, buttons, a phone's swipe): the screen on view says what they do.
  var onMove = null;
  addEventListener("popstate", function () { if (onMove) onMove(history.state || {}); });

  // Every screen gets a number: an answer meant for an earlier one is ignored.
  function show(state, head) {
    view++; clearTimeout(timer); onMove = null;
    document.body.style.setProperty("--head", head + "px");
    page.dataset.state = state; page.replaceChildren(); nav.replaceChildren();
    return view;
  }
  // The navy part ends a little below the top edge of the first card, whatever is above it.
  function fit() {
    var form = page.querySelector("form"), card = form || page.querySelector(".skills, .board, .note");
    if (!card) return;
    var top = card.getBoundingClientRect().top + scrollY;
    document.body.style.setProperty("--head", (form ? (innerWidth > 900 ? 400 : top + 120) : top + 44) + "px");
  }
  new MutationObserver(fit).observe(page, { childList: true, subtree: true });
  addEventListener("resize", fit);
  function links() { nav.replaceChildren.apply(nav, arguments); }
  function later(mine, ms, fn) {
    clearTimeout(timer);
    timer = setTimeout(function () { if (mine !== view) return; if (document.hidden) return later(mine, 2000, fn); fn(); }, ms);
  }

  // ---------- finding your result ----------
  var ERR = {
    NO_MATCH: "No candidate has this number and phone together. Check both.",
    BAD_REQUEST: "Write the 6-digit candidate number and the full phone number.",
    TOO_MANY: "Too many tries. Wait 15 minutes, or open your results in our Telegram bot.",
    OFFLINE: "No connection. Check the internet and try again."
  };
  function find(text) {
    show("find", 400);
    var known = false; try { known = !!localStorage.getItem("mf-in"); } catch (e) {}
    links(el("a", { href: "/register" }, known ? "My test" : "Register"), el("a", { href: "/me" }, known ? "My results" : "Sign in"), el("a", { href: "/register#/admin" }, "Staff"));
    var cn = el("input", { name: "cn", inputMode: "numeric", autocomplete: "off", maxLength: 6 });
    var phone = el("input", { name: "phone", type: "tel", autocomplete: "tel", maxLength: 20, placeholder: "90 123 45 67" });
    var err = el("p", { class: "err", role: "alert" }, text || ""), go = el("button", { class: "btn" }, "Show my results");
    cn.oninput = function () { cn.value = cn.value.replace(/\D/g, ""); err.textContent = ""; };
    phone.oninput = function () { err.textContent = ""; };
    var send = async function (e) {
      e.preventDefault(); go.disabled = true; go.textContent = "Looking…";
      var who = { cn: cn.value, phone: phone.value }, d = await ask("/api/results/view", who);
      if (d.ok) { keep.set("results_who", JSON.stringify(who)); return mine(who, d); }
      go.disabled = false; go.textContent = "Show my results";
      err.textContent = ERR[d.error] || "The results couldn't be loaded. Try again in a minute.";
      (cn.value.length === 6 ? phone : cn).focus();
    };
    page.append(el("div", { class: "find" },
      el("div", {}, el("h1", {}, "Your mock test results"), el("p", { class: "lede" }, "Listening and Reading are here the moment you finish them. Writing and Speaking follow when your teacher has marked them.")),
      el("form", { noValidate: true, onsubmit: send },
        el("label", {}, "Candidate number", cn), el("label", {}, "Phone number", el("small", {}, "The one you registered with"), phone), err, go,
        el("p", { class: "alt" }, "Your result document is in ", el("a", { href: "https://t.me/ajmockbot?start=results", target: "_blank", rel: "noopener" }, "our Telegram bot"), "."))));
    if (innerWidth > 720) cn.focus({ preventScroll: true });
  }

  // ---------- one result ----------
  function detail(r, s) {
    var n = num(r[s]), raw = r[s + "Raw"], cut = CUTS[s], next = null;
    if (n === null) {
      if (!cut) return r.state === "taking" && s === "writing" ? "Your teacher marks it after the test" : "Waiting for your teacher's mark";
      return r.state === "taking" ? "Not finished yet" : "No result";
    }
    if (raw === null || raw === undefined) return cut ? "Marked automatically" : "Marked by your teacher";
    for (var i = 0; i < cut.length; i++) if (cut[i][0] > raw) next = cut[i];
    return raw + " of 40 correct" + (next && next[1] > n ? ", " + (next[0] - raw) + " more for " + band(next[1]) : "");
  }
  function steps(n) {
    var box = el("div", { class: "steps", "aria-hidden": "true" });
    var step = function (k) { var e = el("i", { class: n !== null && n * 2 > k ? "on" : "" }); e.style.setProperty("--i", k); return e; };
    for (var i = 0; i < 9; i++) box.append(el("span", {}, step(i * 2), step(i * 2 + 1)));
    return box;
  }
  // The number climbs with its line, half a band at a time.
  function climb(b, n, wait) {
    if (still || !n) return;
    var k = 0, end = Math.round(n * 2);
    b.setAttribute("aria-label", band(n)); b.textContent = "0.0";
    setTimeout(function tick() { k++; b.textContent = band(Math.min(k, end) / 2); if (k < end) setTimeout(tick, 48); }, wait + 60);
  }
  // `was`: the same result as last shown, so only what is new moves.
  function result(name, r, was, open) {
    var o = overall(r), out = document.createDocumentFragment(), box = el("section", { class: "skills" }), moved = 0;
    out.append(el("header", { class: "lead" },
      el("div", {}, el("h1", {}, name || "Candidate " + r.cn), el("p", {}, [r.test, day(r.at), "No. " + r.cn].filter(Boolean).join(" · "))),
      o !== null ? el("div", { class: "over" }, el("b", {}, band(o)), el("span", {}, "Overall band"))
        : el("div", { class: "over wait" }, el("span", {}, "The overall band comes when all four parts are marked."))));
    SKILLS.forEach(function (s) {
      var n = num(r[s]), fresh = n !== null && (!was || num(was[s]) !== n), b = el("b", {}, n === null ? "–" : band(n));
      var can = !!open && Breakdown.has(r, s), row = el("div", { class: "skill" + (n === null ? " none" : "") + (fresh ? " go" : "") + (can ? " can" : "") }, el("div", {}, el("h2", {}, can ? el("button", { type: "button", onclick: function () { open(s); } }, NAMES[s]) : NAMES[s]), el("p", {}, detail(r, s)), can ? el("p", { class: "see", "aria-hidden": "true" }, "See stats") : ""), steps(n), b);
      row.style.setProperty("--row", moved); box.append(row);
      if (!fresh) return;
      climb(b, n, moved * 170); moved++;
      if (was) $("say").textContent = NAMES[s] + ": " + band(n);
    });
    var axis = el("div", { class: "steps" });
    for (var i = 1; i < 10; i++) axis.append(el("span", {}, String(i)));
    box.append(el("div", { class: "axis", "aria-hidden": "true" }, axis));
    out.append(box);
    return out;
  }
  // Question types under a result; what was chosen stays while the page updates itself.
  var picked = { all: false, skill: "listening", more: false };
  function kinds(list, r) { var box = el("div", { class: "kinds" }); Breakdown.kinds(box, list, r, picked); return box; }
  function printButton() { return el("button", { class: "btn quiet", type: "button", onclick: function () { print(); } }, "Print or save as PDF"); }

  function mine(who, first) {
    var me = show("mine", 280), now = null, last = "", chosen = (history.state || {}).test || "", part = (history.state || {}).part || "", seen = null;
    onMove = function (at) { chosen = at.test || ""; part = at.part || ""; now = null; if (seen) draw(seen); scrollTo(0, 0); };
    links(el("a", { href: "/me#progress" }, "My progress"), el("button", { type: "button", onclick: function () { keep.set("results_who", ""); if (who.attempt) window.close(); find(); } }, who.attempt ? "Close" : "Another number"));
    function draw(d) {
      seen = d;
      var list = d.results, sig = JSON.stringify(list) + chosen + "/" + part;
      if (sig === last) return;
      last = sig;
      if (!list.length) {
        page.replaceChildren(el("header", { class: "lead" }, el("div", {}, el("h1", {}, d.name || "Candidate " + d.cn), el("p", {}, "No. " + d.cn))),
          el("section", { class: "note" }, el("h2", {}, "No results yet"), el("p", {}, "Listening and Reading appear here by themselves as soon as you finish them. You can leave this page open.")));
        return;
      }
      var r = list.filter(function (x) { return key(x) === chosen; })[0] || list[0];
      if (part && Breakdown.has(r, part)) { now = null; return stats(r); }
      var note = r.state === "taking" ? "The test is still going. This page updates by itself." : "New marks appear here by themselves.";
      page.replaceChildren(result(d.name, r, now && key(now) === key(r) ? now : null, function (s) { part = s; now = null; history.pushState({ test: key(r), part: s, inside: true }, ""); draw(d); scrollTo(0, 0); page.focus({ preventScroll: true }); }),
        el("div", { class: "under" }, overall(r) === null ? el("p", { class: "live" }, note) : el("p"), printButton()), kinds(list, r));
      now = r;
      var rest = list.filter(function (x) { return x !== r; });
      if (!rest.length) return;
      var body = el("tbody"), head = el("tr", {}, el("th", { scope: "col" }, "Test"));
      SKILLS.concat("overall").forEach(function (s) { head.append(el("th", { scope: "col" }, NAMES[s])); });
      rest.forEach(function (x) {
        body.append(line(x, x.test, day(x.at), function () {
          chosen = key(x); part = ""; picked.all = false; now = null; history.pushState({ test: chosen }, ""); draw(d);
          scrollTo({ top: 0, behavior: still ? "auto" : "smooth" }); page.focus({ preventScroll: true });
        }));
      });
      page.append(el("section", { class: "past" }, el("h2", {}, "Other tests"), el("div", { class: "board" }, el("div", { class: "scroll" }, el("table", {}, el("thead", {}, head), body)))));
    }
    // The stats of one paper, the same page a signed-in person sees.
    function stats(r) {
      page.innerHTML = Breakdown.html(r, part, { back: "Back to the result", sub: [r.test, day(r.at)].filter(Boolean).join(", ") });
      page.querySelector("[data-back]").onclick = function () { if ((history.state || {}).inside) return history.back(); part = ""; draw(seen); };
      var other = page.querySelector("[data-part]");
      if (other) other.onclick = function () { part = other.getAttribute("data-part"); history.replaceState(Object.assign({}, history.state, { test: key(r), part: part }), ""); draw(seen); scrollTo(0, 0); page.focus({ preventScroll: true }); };
    }
    function again() {
      var quiet = now && now.state !== "taking" && Date.now() - Date.parse(now.at) > 600000;
      later(me, quiet ? 60000 : 5000, async function () {
        var d = await ask("/api/results/view", who);
        if (me !== view) return;
        if (d.ok) draw(d);
        again();
      });
    }
    draw(first); again(); page.focus({ preventScroll: true });
  }

  // ---------- everybody ----------
  // `before`: the same row as last shown (staff only), so new bands light up.
  function line(r, title, sub, open, staff, before) {
    var tr = el("tr", {}, el("td", {}, el("button", { type: "button", onclick: open }, title), el("small", {}, sub)));
    if (staff) {
      var at = r.stages || {}, doing = at.reading ? "Writing" : at.listening ? "Reading" : "Listening";
      tr.append(el("td", {}, r.test, r.state === "taking" ? el("small", { class: "doing" }, "On " + doing + " now") : el("small", {}, (today(r.at) ? "Today" : day(r.at)) + ", " + clock(r.at))));
    }
    SKILLS.concat("overall").forEach(function (s) {
      var n = s === "overall" ? overall(r) : num(r[s]), was = before && (s === "overall" ? overall(before) : num(before[s]));
      var td = el("td", { class: n === null ? "no" : before && was !== n ? "fresh" : "" }, n === null ? "–" : band(n));
      if (n !== null) { var bar = el("i", { class: "bar" }); bar.style.setProperty("--v", n); td.append(bar); }
      tr.append(td);
    });
    return tr;
  }
  function board() {
    var me = show("board", 290), all = null, prev = {}, when = "", q = "", sort = "at", down = true, sig = "", opened = "", heads = {};
    links(el("a", { href: "/teacher" }, "Marking"), el("a", { href: "/register#/admin" }, "Admin"));
    var facts = el("header", { class: "facts" }, el("h1", {}, "Results")), body = el("tbody"), empty = el("p", { class: "empty" }, "Loading…");
    var box = el("div", { class: "when", role: "group", "aria-label": "Period" });
    var search = el("input", { type: "search", placeholder: "Name, number or test", "aria-label": "Search", oninput: function () { q = search.value.trim().toLowerCase(); rows(); } });
    var again = el("button", { class: "btn quiet", type: "button", title: "Brings the marks typed in the Google Sheet over now. It also happens by itself every hour", onclick: function () { sync(); } }, "Get teacher's marks");
    [["today", "Today"], ["week", "7 days"], ["all", "All"]].forEach(function (x) { box.append(el("button", { type: "button", onclick: function () { when = x[0]; rows(); }, "data-w": x[0] }, x[1])); });
    var tr = el("tr");
    [["name", "Candidate"], ["at", "Test"]].concat(SKILLS.concat("overall").map(function (s) { return [s, NAMES[s]]; })).forEach(function (x) {
      heads[x[0]] = el("th", { scope: "col" }, el("button", { type: "button", onclick: function () { down = sort === x[0] ? !down : x[0] !== "name"; sort = x[0]; rows(); } }, x[1]));
      tr.append(heads[x[0]]);
    });
    page.append(facts, el("section", { class: "board all" }, el("div", { class: "tools" }, box, search, again), el("div", { class: "scroll" }, el("table", {}, el("thead", {}, tr), body)), empty));

    function inside(r) { return when === "all" || r.state === "taking" || (when === "today" ? today(r.at) : Date.now() - Date.parse(r.at) < 7 * 864e5); }
    function mean(s, list) { var v = list.map(function (r) { return num(r[s]); }).filter(function (n) { return n !== null; }); return v.length ? band(v.reduce(function (a, b) { return a + b; }) / v.length) : "–"; }
    function fact(n, t) { return el("div", {}, el("b", {}, String(n)), el("span", {}, t)); }
    function rows(live) {
      if (!all) return;
      var span = all.filter(inside), taking = all.filter(function (r) { return r.state === "taking"; }).length;
      var list = span.filter(function (r) { return !q || (r.name + " " + r.cn + " " + r.test).toLowerCase().indexOf(q) !== -1; });
      var val = function (r) { return sort === "at" ? Date.parse(r.at) || 0 : sort === "name" ? (r.name || "\uffff").toLowerCase() : sort === "overall" ? overall(r) : num(r[sort]); };
      list.sort(function (a, b) { var x = val(a), y = val(b); if (x === y) return 0; if (x === null) return 1; if (y === null) return -1; return (x < y ? -1 : 1) * (down ? -1 : 1); });
      for (var h in heads) { if (h === sort) heads[h].setAttribute("aria-sort", down ? "descending" : "ascending"); else heads[h].removeAttribute("aria-sort"); }
      [].forEach.call(box.children, function (b) { b.setAttribute("aria-pressed", String(b.dataset.w === when)); });
      facts.replaceChildren(facts.firstChild, fact(taking, "taking a test now"), fact(span.length - taking, { today: "finished today", week: "finished in 7 days", all: "finished in all" }[when]), fact(mean("listening", span), "average Listening"), fact(mean("reading", span), "average Reading"));
      body.replaceChildren.apply(body, list.map(function (r) { return line(r, r.name || "Not registered", "No. " + r.cn, function () { history.pushState({ sheet: key(r) }, ""); picked.all = false; open(r); }, true, live ? prev[key(r)] || {} : null); }));
      empty.hidden = !!list.length;
      empty.textContent = q ? "Nobody matches “" + search.value.trim() + "”." : when === "today" ? "No results today yet. They appear here by themselves." : "No results yet.";
    }
    function open(r, was) {
      opened = key(r);
      var types = el("div", { class: "kinds" }), told = el("p", { class: "told", role: "status" }, "Loading the question types…"), id = opened;
      sheet.replaceChildren(result(r.name || "Not registered", r, was), types, el("div", { class: "under" }, told, printButton(), el("button", { class: "btn", type: "button", onclick: function () { sheet.close(); } }, "Close")));
      if (!sheet.open) sheet.showModal();
      // Everybody's marks at once would be heavy: they are asked for one person, when opened.
      ask("/api/admin/results/person?cn=" + encodeURIComponent(r.cn)).then(function (d) {
        if (opened !== id || !types.isConnected) return;
        told.textContent = d.error ? "The question types could not be loaded. Open the result again." : "";
        var one = (d.results || []).filter(function (x) { return key(x) === id; })[0];
        if (!d.error && !Breakdown.kinds(types, d.results, one, picked)) told.textContent = "No question types were kept for this test.";
      });
    }
    function reopen(at) { (all || []).forEach(function (r) { if (key(r) === at.sheet) open(r); }); }
    onMove = function (at) { if (at.sheet) reopen(at); else if (sheet.open) sheet.close(); };
    // Closed by its button, Escape or a click beside it: its entry in the history goes too.
    sheet.onclose = function () { opened = ""; if ((history.state || {}).sheet) history.back(); };
    sheet.onclick = function (e) {
      if (e.target !== sheet) return;
      var b = sheet.getBoundingClientRect();
      if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) sheet.close();
    };
    async function load() {
      var d = await ask("/api/admin/results");
      if (me !== view) return;
      if (d.status === 403) { keep.set("adminIn", ""); return find("To see everybody's results, sign in on the admin page again."); }
      if (d.ok && JSON.stringify(d.results) !== sig) {
        var live = !!all;
        sig = JSON.stringify(d.results); all = d.results;
        if (!when) when = all.some(function (r) { return r.state === "taking" || today(r.at); }) ? "today" : "all";
        rows(live);
        if (opened) all.forEach(function (r) { if (key(r) === opened && JSON.stringify(r) !== JSON.stringify(prev[opened])) open(r, prev[opened]); });
        prev = {}; all.forEach(function (r) { prev[key(r)] = r; });
        if (!live && (history.state || {}).sheet) reopen(history.state); // a reloaded page
      } else if (!d.ok && !all) empty.textContent = ERR[d.error] || "The results couldn't be loaded. Trying again…";
      later(me, 4000, load);
    }
    async function sync() {
      again.disabled = true; again.textContent = "Getting marks…";
      var d = await ask("/api?sheet=Results");
      if (me !== view) return;
      again.disabled = false; again.textContent = d.error ? "Try again" : "Get teacher's marks";
      load();
    }
    load().then(function () { if (me === view) sync(); });
  }

  // ---------- start ----------
  async function start() {
    var t = /^#t=([\w-]{16,64})$/.exec(location.hash), who = null, n;
    if (t) {
      who = { attempt: t[1] };
      keep.set("results_who", JSON.stringify(who));
      history.replaceState(null, "", location.pathname); // not left in the address bar
    } else try { who = JSON.parse(keep.get("results_who")); } catch (e) {}
    if (!t && keep.get("adminIn")) return board();
    if (!who) return find();
    var d = await ask("/api/results/view", who);
    for (n = 0; who.attempt && !d.ok && n < 12; n++) { // it may still be on its way from the computer
      if (!n) { show("wait", 280); page.append(el("header", { class: "lead" }, el("div", {}, el("h1", {}, "Your results are on their way"), el("p", {}, "This takes a few seconds.")))); }
      await new Promise(function (r) { setTimeout(r, 1500); });
      d = await ask("/api/results/view", who);
    }
    if (d.ok) return mine(who, d);
    if (d.error !== "OFFLINE") keep.set("results_who", "");
    find(who.attempt ? "This result couldn't be opened. Find it with your number and phone." : ERR[d.error]);
  }
  window.addEventListener("hashchange", function () { if (/^#t=/.test(location.hash)) start(); });
  start();
})();
