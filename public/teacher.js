// The marking page. It works like the Google Sheet it replaces: click a cell, type a band, Enter
// goes one down, arrows and Tab move, a column can be pasted, Ctrl+Z takes back. Every mark is
// saved by itself; without internet it waits in this browser and is sent as soon as it is back.
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); }, sheet = $("sheet"), paper = $("paper"), state = $("state");
  var FIELDS = ["writing", "speaking"], NAME = { listening: "Listening", reading: "Reading", writing: "Writing", speaking: "Speaking", overall: "Overall" };
  var rows = null, by = {}, today = "", next = "", me = "", day = "", show = "todo", q = "", sort = "time", down = false, shown = [], undo = [], open = "", sending = false, timer = 0, trouble = "", papers = {};
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return "&#" + c.charCodeAt(0) + ";"; }); };
  var key = function (r) { return r.cn + "|" + r.testId; };
  var num = function (v) { var n = parseFloat(String(v || "").replace(",", ".")); return isFinite(n) ? n : null; }, band = function (v) { var n = num(v); return n === null ? "" : n.toFixed(1); };

  // ---------- marks on their way ----------
  // {"<cn>|<test>|<field>": band}. Kept in this browser until the server has them.
  var KEEP = "mf-marks", wait = {}; try { wait = JSON.parse(localStorage.getItem(KEEP)) || {}; } catch (e) {}
  function keep() { try { if (Object.keys(wait).length) localStorage.setItem(KEEP, JSON.stringify(wait)); else localStorage.removeItem(KEEP); } catch (e) {} }
  function ask(op, body) {
    var o = body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { headers: {}, cache: "no-store" };
    if (window.TgWindow) o.headers["X-Telegram-Init-Data"] = TgWindow.data;
    return fetch("/api/teacher/" + op, o).then(function (r) { return r.json(); }).catch(function () { return { ok: false, error: "OFFLINE" }; });
  }
  function say() {
    var n = Object.keys(wait).length;
    state.className = trouble ? "bad" : n || sending ? "busy" : "ok";
    state.textContent = trouble === "OFFLINE" ? "No internet. " + (n === 1 ? "1 mark is" : n + " marks are") + " kept here and saved as soon as it is back." : trouble || (n || sending ? "Saving…" : "All marks are saved");
    $("undo").hidden = !undo.length;
  }
  function later(ms) { clearTimeout(timer); timer = setTimeout(send, ms); }
  function send() {
    var list = Object.keys(wait);
    if (sending || !list.length) return;
    var sent = {}; list.slice(0, 100).forEach(function (k) { sent[k] = wait[k]; });
    sending = true; say();
    ask("mark", { marks: Object.keys(sent).map(function (k) { var p = k.split("|"); return { cn: p[0], testId: p[1], field: p[2], band: sent[k] }; }) }).then(function (r) {
      sending = false;
      if (!r.rows) { // nothing was taken
        trouble = r.error === "SIGN_IN" ? "You are signed out. Sign in again and the marks are saved." : r.error === "NOT_A_TEACHER" ? "The test centre switched marking off for you. Please ask them." : r.error === "OFFLINE" ? "OFFLINE" : "Not saved yet. Trying again…";
        say(); if (r.error === "SIGN_IN" && !window.TgWindow) Account.signIn("/teacher");
        return later(r.error === "NOT_A_TEACHER" ? 60000 : 5000);
      }
      trouble = "";
      var no = {}; (r.refused || []).forEach(function (x) { no[x.cn + "|" + x.testId + "|" + x.field] = x.error; });
      Object.keys(sent).forEach(function (k) {
        if (wait[k] !== sent[k]) return; // typed again meanwhile: goes with the next one
        delete wait[k];
        var c = cell(k); if (no[k]) { trouble = "One mark could not be saved: that test is not there any more. Reload the page."; if (c) c.classList.add("bad"); } else if (c) flag(c, "saved");
      });
      r.rows.forEach(function (x) { var row = by[x.cn + "|" + x.testId]; if (!row) return; if (!pending(row)) row.overall = x.overall; paintOverall(row); });
      keep(); say(); if (Object.keys(wait).length) later(50);
    });
  }
  function pending(r) { return FIELDS.some(function (f) { return key(r) + "|" + f in wait; }); }
  addEventListener("online", function () { later(0); }); addEventListener("beforeunload", function (e) { if (Object.keys(wait).length && trouble !== "OFFLINE") { e.preventDefault(); } });

  // ---------- the table ----------
  function off(r, f) { // why nothing can be typed here
    if (r.only === "lr") return "Not in this test";
    if (f === "writing" && r.state === "waiting") return "Not started";
    if (f === "writing" && r.state === "taking") return "After the test";
    return "";
  }
  function todo(r) { return FIELDS.some(function (f) { return !off(r, f) && num(r[f]) === null; }); }
  function overall(r) { var v = ["listening", "reading", "writing", "speaking"].map(function (f) { return num(r[f]); }); return v.indexOf(null) >= 0 ? "-" : String(Math.round(v.reduce(function (a, b) { return a + b; }) / 4 * 2) / 2); }
  function dayName(d) {
    if (!d) return "No date";
    var t = new Date(d + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "long", year: d.slice(0, 4) === today.slice(0, 4) ? undefined : "numeric", timeZone: "UTC" });
    return d === today ? "Today, " + t : d === next && d > today ? "Next test, " + t : t;
  }
  function inDay() { return rows.filter(function (r) { return day === "all" || r.day === day; }); }
  function pick() { // which lines are on the page; a line that was just marked stays until something is chosen again
    var t = q.trim().toLowerCase(), list = inDay().filter(function (r) { return (show === "all" || todo(r)) && (!t || (r.name + " " + r.cn).toLowerCase().indexOf(t) >= 0); });
    var val = sort === "name" ? function (r) { return r.name.toLowerCase(); } : function (r) { return (r.day < today ? "0" : "1") + (r.speakAt || "99") + r.name.toLowerCase(); };
    list.sort(function (a, b) { var x = val(a), y = val(b); if (day === "all" && a.day !== b.day) return a.day < b.day ? 1 : -1; return (x < y ? -1 : x > y ? 1 : 0) * (down ? -1 : 1); });
    shown = list.map(key);
  }
  function cellHTML(r, f) {
    var why = off(r, f), who = r.by && r.by[f];
    if (why) return '<td class="mark off" data-l="' + NAME[f] + '">' + why + "</td>";
    return '<td class="mark" data-l="' + NAME[f] + '" data-k="' + esc(key(r) + "|" + f) + '"' + (who ? ' title="Marked by ' + esc(who) + '"' : "") + '><input inputmode="decimal" autocomplete="off" maxlength="5" placeholder="–" aria-label="' + NAME[f] + " band, " + esc(r.name || r.cn) + '" value="' + band(r[f]) + '"></td>';
  }
  function lineHTML(r) {
    var st = r.state === "taking" ? "Taking it now" : r.state === "waiting" ? "Not started yet" : day === "all" ? dayName(r.day) : new Date(r.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    return '<tr data-r="' + esc(key(r)) + '"' + (open === key(r) ? ' class="on"' : "") + "><td><strong>" + esc(r.name || "Not registered") + "</strong><small>" + esc(r.cn) + '</small></td><td class="when">' + (r.speakAt ? '<span class="only-ph">Speaking at </span>' + r.speakAt : "") + '</td><td class="test">' + (r.test ? "<strong>" + esc(r.test) + '</strong><span class="only-ph">, </span>' : "") + "<small>" + st + "</small></td>" +
      ["listening", "reading"].map(function (f) { return '<td class="n" data-l="' + NAME[f] + '">' + (band(r[f]) || '<span class="none">–</span>') + "</td>"; }).join("") + cellHTML(r, "writing") + cellHTML(r, "speaking") +
      '<td class="o" data-l="Overall">' + (band(r.overall) || '<span class="none">–</span>') + '</td><td class="paper">' + (r.state === "in" && r.only !== "lr" ? '<button type="button" class="read" aria-expanded="' + (open === key(r)) + '">Read<span> writing</span></button>' : "") + "</td></tr>";
  }
  function counts() {
    var list = inDay(), n = list.filter(todo).length, b = document.querySelectorAll("[data-show]");
    b[0].innerHTML = "To mark <b>" + n + "</b>"; b[1].innerHTML = "All <b>" + list.length + "</b>";
    [].forEach.call(b, function (x) { x.setAttribute("aria-pressed", String(x.dataset.show === show)); });
  }
  function draw() {
    $("tools").hidden = false; counts();
    var days = {}; rows.forEach(function (r) { days[r.day] = 1; }); days = Object.keys(days).sort().reverse();
    $("day").innerHTML = days.map(function (d) { return '<option value="' + d + '">' + esc(dayName(d)) + "</option>"; }).join("") + '<option value="all">All days</option>'; $("day").value = day;
    if (!shown.length) {
      sheet.innerHTML = '<div class="wrap"><div class="empty"><h2>' + (q ? "Nobody matches “" + esc(q) + "”" : show === "todo" && inDay().length ? "Everything is marked" : "No candidates yet") + "</h2><p>" + (q ? "Check the name or the number, or choose All days." : show === "todo" && inDay().length ? "New tests appear here by themselves. Choose All to correct a mark." : "Candidates appear here when they register and when they finish a test.") + "</p></div></div>";
      return;
    }
    var th = function (id, t) { return "<th" + (sort === id ? ' aria-sort="' + (down ? "descending" : "ascending") + '"' : "") + (id === "time" ? ' class="when"' : "") + '><button type="button" data-sort="' + id + '">' + t + "</button></th>"; };
    sheet.innerHTML = '<div class="wrap"><table><thead><tr>' + th("name", "Candidate") + th("time", "Speaking at") + '<th class="test">Test</th><th>Listening</th><th>Reading</th><th>Writing</th><th>Speaking</th><th>Overall</th><th><span class="sr">What they wrote</span></th></tr></thead><tbody>' +
      shown.map(function (k) { return lineHTML(by[k]); }).join("") + '</tbody></table></div><p class="help">Type 6.5, 6,5 or 65. <kbd>Enter</kbd> goes down, <kbd>Tab</kbd> goes right, <kbd>Ctrl</kbd> <kbd>Z</kbd> takes back. You can paste a column from Google Sheets. Overall is worked out by itself.</p>';
    Object.keys(wait).forEach(function (k) { var c = cell(k); if (c) flag(c, "wait"); });
  }
  function cell(k) { return [].filter.call(sheet.querySelectorAll("td[data-k]"), function (c) { return c.dataset.k === k; })[0] || null; }
  function lineOf(k) { return [].filter.call(sheet.querySelectorAll("tr[data-r]"), function (t) { return t.dataset.r === k; })[0] || null; }
  function flag(c, name) { c.classList.remove("wait", "saved", "bad"); var t = c.querySelector(".tip"); if (t) t.remove(); if (name) { void c.offsetWidth; c.classList.add(name); } }
  function paintOverall(r) { var t = lineOf(key(r)); if (t) t.querySelector(".o").innerHTML = band(r.overall) || '<span class="none">–</span>'; }

  // ---------- typing ----------
  // "" clears the mark, null is not a band.
  function read(text) {
    var s = String(text).trim().replace(",", ".");
    if (s === "" || s === "-" || s === "–") return "";
    if (/^\d[05]$/.test(s) && s !== "10") s = s[0] + "." + s[1];
    var n = Number(s);
    return /^\d(\.\d?)?$/.test(s) && n <= 9 && n * 2 === Math.round(n * 2) ? n.toFixed(1) : null;
  }
  function put(r, f, v, quiet) { // v from read(); true when something changed
    var k = key(r) + "|" + f, c = cell(k), was = band(r[f]);
    if (c) { c.firstChild.value = v; }
    if (open === key(r) && f === "writing" && $("paper-band")) { $("paper-band").value = v; $("paper-band").classList.remove("bad"); }
    if (v === was) { if (c && c.classList.contains("bad")) flag(c, k in wait ? "wait" : ""); return false; }
    if (!quiet) { undo.push([k, was]); if (undo.length > 100) undo.shift(); }
    r[f] = v || "-"; r.overall = overall(r); (r.by = r.by || {})[f] = v ? me : "";
    wait[k] = v; keep(); if (c) { flag(c, "wait"); c.title = v ? "Marked by " + me : ""; } paintOverall(r); counts(); if (trouble !== "OFFLINE") trouble = ""; say(); later(600);
    return true;
  }
  function commit(input) {
    var c = input.parentNode, p = c.dataset.k.split("|"), r = by[p[0] + "|" + p[1]], v = read(input.value);
    if (v === null) { flag(c, "bad"); c.insertAdjacentHTML("beforeend", '<div class="tip" role="alert">Bands go from 0 to 9 in halves, for example 6.5</div>'); return false; }
    put(r, p[2], v); return true;
  }
  function inputs(f) { return [].filter.call(sheet.querySelectorAll("td[data-k] input"), function (i) { return i.parentNode.dataset.k.split("|")[2] === f; }); }
  function go(input, by1, side) {
    var f = input.parentNode.dataset.k.split("|")[2], to;
    if (side) { var t = input.closest("tr").querySelectorAll("td[data-k] input"), i = [].indexOf.call(t, input); to = t[i + side]; }
    else { var l = inputs(f); to = l[l.indexOf(input) + by1]; }
    if (to) { to.focus(); to.select(); to.scrollIntoView({ block: "nearest" }); } else if (!side) input.select();
  }
  sheet.addEventListener("focusin", function (e) { if (e.target.matches("td.mark input")) e.target.select(); });
  sheet.addEventListener("click", function (e) { if (e.target.matches("td.mark:not(.off)")) e.target.querySelector("input").focus(); });
  sheet.addEventListener("focusout", function (e) { if (e.target.matches("td.mark input")) commit(e.target); });
  sheet.addEventListener("input", function (e) { if (e.target.matches("td.mark input") && e.target.parentNode.classList.contains("bad")) flag(e.target.parentNode, ""); });
  sheet.addEventListener("keydown", function (e) {
    var i = e.target; if (!i.matches("td.mark input")) return;
    var p = i.parentNode.dataset.k.split("|");
    if (e.key === "Enter" || e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (commit(i)) go(i, e.key === "ArrowUp" || (e.key === "Enter" && e.shiftKey) ? -1 : 1); }
    else if (e.key === "ArrowLeft" && !e.shiftKey) { e.preventDefault(); if (commit(i)) go(i, 0, -1); }
    else if (e.key === "ArrowRight" && !e.shiftKey) { e.preventDefault(); if (commit(i)) go(i, 0, 1); }
    else if (e.key === "Escape") { e.preventDefault(); flag(i.parentNode, ""); i.value = band(by[p[0] + "|" + p[1]][p[2]]); i.select(); }
  });
  // A block copied from Google Sheets: down from this cell, and to the right.
  sheet.addEventListener("paste", function (e) {
    var i = e.target; if (!i.matches("td.mark input")) return;
    var text = (e.clipboardData || window.clipboardData).getData("text").replace(/\r/g, "").replace(/\n$/, ""); if (!/[\n\t]/.test(text)) return;
    e.preventDefault();
    var p = i.parentNode.dataset.k.split("|"), from = shown.indexOf(p[0] + "|" + p[1]), f0 = FIELDS.indexOf(p[2]), wrong = 0, done = 0;
    text.split("\n").forEach(function (l, n) {
      var r = by[shown[from + n]]; if (!r) return;
      l.split("\t").forEach(function (t, m) {
        var f = FIELDS[f0 + m]; if (!f || off(r, f)) return;
        var v = read(t); if (v === null) wrong++; else if (put(r, f, v)) done++;
      });
    });
    if (wrong) { trouble = wrong + (wrong === 1 ? " pasted cell is" : " pasted cells are") + " not a band and stayed as they were."; say(); }
  });
  function takeBack() {
    var u = undo.pop(); if (!u) return;
    var p = u[0].split("|"), r = by[p[0] + "|" + p[1]]; if (r) put(r, p[2], u[1], true);
    say(); var c = cell(u[0]); if (c) { c.firstChild.focus(); c.firstChild.select(); }
  }
  $("undo").onclick = takeBack;
  document.addEventListener("keydown", function (e) {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.code === "KeyZ") {
      var i = document.activeElement;
      if (i && i.matches("td.mark input")) { var p = i.parentNode.dataset.k.split("|"); if (i.value !== band(by[p[0] + "|" + p[1]][p[2]])) return; } // still typing: the browser takes back letters
      else if (i && /^(INPUT|TEXTAREA)$/.test(i.tagName)) return;
      e.preventDefault(); takeBack();
    }
    if (e.key === "Escape" && open && !(document.activeElement && document.activeElement.matches("td.mark input"))) closePaper();
  });

  // ---------- what they wrote ----------
  function closePaper() { var t = lineOf(open), b = t && t.querySelector(".read"); if (t) t.classList.remove("on"); if (b) { b.setAttribute("aria-expanded", "false"); b.focus({ preventScroll: true }); } open = ""; paper.hidden = true; paper.innerHTML = ""; document.body.classList.remove("with-paper"); }
  function openPaper(k) {
    if (open === k) return closePaper();
    if (open) closePaper();
    var r = by[k], t = lineOf(k); open = k; t.classList.add("on"); t.querySelector(".read").setAttribute("aria-expanded", "true"); document.body.classList.add("with-paper");
    paper.hidden = false; paper.style.animation = "none"; void paper.offsetWidth; paper.style.animation = "";
    paper.innerHTML = '<div class="paper-head"><div><strong>' + esc(r.name || r.cn) + "</strong><small>" + esc(r.test) + ", No. " + esc(r.cn) + '</small></div><label>Writing band<input id="paper-band" inputmode="decimal" autocomplete="off" maxlength="5" placeholder="–" value="' + band(r.writing) + '"></label><button type="button" id="paper-x">Close</button></div><p class="say">Getting the writing…</p>';
    var b = $("paper-band"), done = function () { var v = read(b.value); b.classList.toggle("bad", v === null); if (v !== null) put(r, "writing", v); return v !== null; };
    b.onblur = done; b.onfocus = function () { b.select(); };
    b.onkeydown = function (e) { if (e.key === "Enter") { e.preventDefault(); if (done()) { b.select(); var n = shown.slice(shown.indexOf(k) + 1).filter(function (x) { return by[x].state === "in" && by[x].only !== "lr"; })[0]; if (n) openPaper(n); } } };
    $("paper-x").onclick = closePaper;
    if (innerWidth > 860) b.focus({ preventScroll: true });
    (papers[k] ? Promise.resolve(papers[k]) : ask("paper?cn=" + r.cn + "&test=" + encodeURIComponent(r.testId))).then(function (d) {
      if (open !== k) return;
      var p = paper.querySelector(".say");
      if (!d.ok) { p.textContent = d.error === "NOT_YET" ? "The test computer has not sent the writing yet. It arrives a minute after the end of the test." : d.error === "OFFLINE" ? "No internet connection." : "The writing could not be loaded."; p.insertAdjacentHTML("beforeend", '<br><button type="button" class="read">Try again</button>'); p.querySelector("button").onclick = function () { closePaper(); openPaper(k); }; return; }
      papers[k] = d;
      var f = document.createElement("iframe"), fresh = d.html.indexOf('<html lang="en">') !== -1 && d.html.indexOf('id="writing"') !== -1; f.title = "Writing of " + (r.name || r.cn);
      // Its copy buttons work, but it can't reach this page. An older file runs no scripts at all.
      f.setAttribute("sandbox", fresh ? "allow-scripts" : "allow-same-origin"); if (fresh) f.setAttribute("allow", "clipboard-write");
      if (!fresh) f.onload = function () { try { var x = f.contentDocument, h = x.querySelector(".module-head.writing") || [].filter.call(x.querySelectorAll("h1,h2,h3"), function (e) { return /writing/i.test(e.textContent); })[0]; if (h) x.defaultView.scrollTo(0, h.getBoundingClientRect().top - 8); } catch (e) {} };
      f.srcdoc = fresh ? d.html.replace('<html lang="en">', '<html lang="en" data-open="writing">') : d.html; p.replaceWith(f);
    });
  }

  // ---------- choosing ----------
  function again() { pick(); draw(); }
  $("find").oninput = function () { q = this.value; again(); };
  $("day").onchange = function () { day = this.value; again(); };
  document.addEventListener("click", function (e) {
    var b = e.target.closest("button"); if (!b) return;
    if (b.dataset.show) { show = b.dataset.show; again(); }
    if (b.dataset.sort) { down = sort === b.dataset.sort ? !down : false; sort = b.dataset.sort; again(); var h = sheet.querySelector('[data-sort="' + sort + '"]'); if (h) h.focus(); }
    if (b.classList.contains("read") && b.closest("tr")) openPaper(b.closest("tr").dataset.r);
    if (b.id === "theme-toggle-btn") { var n = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; document.documentElement.dataset.theme = n; try { localStorage.setItem("theme", n); } catch (x) {} label(); }
  });
  function label() {
    $("theme-toggle-btn").innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (document.documentElement.dataset.theme === "dark"
      ? '<circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4"/>' : '<path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z"/>') + "</svg>";
  }
  label();

  // ---------- the list from the server ----------
  function stop(h, p, button) { $("tools").hidden = true; state.textContent = ""; state.className = ""; sheet.innerHTML = '<div class="empty"><h2>' + h + "</h2><p>" + p + "</p>" + (button || "") + "</div>"; }
  function take(d) {
    var first = !rows, typing = document.activeElement && document.activeElement.matches("td.mark input, #paper-band");
    var fresh = {}; d.rows.forEach(function (r) {
      var k = key(r); fresh[k] = r;
      FIELDS.forEach(function (f) { if (k + "|" + f in wait) { r[f] = wait[k + "|" + f] || "-"; r.overall = overall(r); } });
    });
    var same = !first && JSON.stringify(rows) === JSON.stringify(d.rows);
    today = d.today; next = d.day; me = d.me; rows = d.rows; 
    if (first) { var has = function (x) { return rows.some(function (r) { return r.day === x; }); }; day = has(today) ? today : has(next) && next > today && !rows.some(function (r) { return r.state === "in" && todo(r); }) ? next : (rows.filter(function (r) { return r.state === "in"; }).map(function (r) { return r.day; }).sort().pop() || (has(next) ? next : "all")); by = fresh; if (!inDay().some(todo)) show = inDay().length ? "all" : "todo"; pick(); draw(); return; }
    by = fresh; if (same) return;
    // New people are added; a line that was here stays, and nothing moves under the cursor.
    var old = shown.filter(function (k) { return by[k]; }); pick(); var now = shown.filter(function (k) { return old.indexOf(k) < 0; });
    shown = old.concat(now);
    if (!typing && !open) return draw();
    counts();
    old.forEach(function (k) { FIELDS.forEach(function (f) { var c = cell(k + "|" + f), i = c && c.firstChild; if (i && i !== document.activeElement && !c.classList.contains("bad")) i.value = band(by[k][f]); }); paintOverall(by[k]); });
    var body = sheet.querySelector("tbody"); if (body) now.forEach(function (k) { body.insertAdjacentHTML("beforeend", lineHTML(by[k])); });
  }
  function load() {
    return ask("list").then(function (d) {
      if (d.ok) { take(d); if (!trouble || trouble === "OFFLINE") trouble = ""; say(); if (Object.keys(wait).length) later(0); if (d.checking) setTimeout(load, 7000); return; }
      if (rows) { if (d.error === "OFFLINE") { trouble = Object.keys(wait).length ? "OFFLINE" : "No internet. You can go on marking, the marks are kept here."; say(); } return; }
      if (d.error === "SIGN_IN") { if (window.TgWindow) return stop("This window is too old", "Close it and open it again from the bot."); stop("Marking", "Sign in with the Telegram account the test centre made a teacher.", '<button type="button" class="go" data-signin="/teacher">Sign in with Telegram</button>'); return Account.signIn("/teacher"); }
      if (d.error === "NOT_A_TEACHER") return stop("This page is for teachers", "Your account can't mark tests. Ask the test centre to switch on “Teacher” for you, then open this page again.", '<a class="go" href="/me">My results</a>');
      stop("The list could not be loaded", "Check your internet connection and try again.", '<button type="button" class="go" onclick="location.reload()">Try again</button>');
    });
  }
  // Staff signed in on the admin page may have no account here.
  Account.info.then(function (i) { if (i.ok && !i.user) ask("list").then(function (d) { if (d.ok) { var a = document.createElement("a"); a.className = "mark"; a.href = "/register#/admin"; a.textContent = "Admin"; $("bar-in").replaceWith(a); } }); });
  document.addEventListener("account-in", function () { location.reload(); });
  setInterval(function () { if (rows && !document.hidden) load(); }, 30000);
  document.addEventListener("visibilitychange", function () { if (rows && !document.hidden) load(); });
  load();
})();
