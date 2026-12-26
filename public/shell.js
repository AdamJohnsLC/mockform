// One menu for everybody with an account, the same on every page: My test, Results, Progress,
// Account. A teacher has Marking first, and no Progress. At the top on a computer, at the
// thumb on a phone (shell.css).
var Shell = (function () {
  "use strict";
  var icon = function (d) { return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + "</svg>"; };
  var TABS = [
    ["test", "/register", "My test", icon('<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 2.8V6.5M16 2.8v3.7M8.8 15.2l2.2 2.2 4.2-4.4"/>')],
    ["results", "/me", "Results", icon('<rect x="4.5" y="3" width="15" height="18" rx="2.5"/><path d="M8.5 8.5h7M8.5 12.5h7M8.5 16.5h4"/>')],
    ["progress", "/me#progress", "Progress", icon('<path d="M3.5 17.5l5.5-6 4 3.5 7.5-8.5M15.5 6.5h5v5"/>')],
    ["marking", "/teacher", "Marking", icon('<path d="M4 20l1-4.2L15.8 5a2 2 0 0 1 2.9 0l.4.4a2 2 0 0 1 0 2.9L8.2 19 4 20zM13.8 7l3.2 3.2"/>')],
    ["account", "/me#account", "Account", icon('<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5c.8-4 3.7-6 7.5-6s6.7 2 7.5 6"/>')]
  ];
  var nav = document.getElementById("tabs"), enter = document.getElementById("bar-in"), mine = location.pathname.indexOf("/me") === 0, now = mine ? "results" : location.pathname.indexOf("/teacher") === 0 ? "marking" : "test";
  // On the person's own page the tabs only change the part after "#": nothing is loaded again.
  function draw(teacher) {
    var order = teacher ? ["marking", "test", "results", "account"] : ["test", "results", "progress", "account"];
    nav.innerHTML = order.map(function (id) {
      var t = TABS.filter(function (x) { return x[0] === id; })[0];
      return '<a href="' + (mine && t[1].indexOf("/me") === 0 ? t[1].slice(3) || "#" : t[1]) + '" data-tab="' + t[0] + '">' + t[3] + "<span>" + t[2] + "</span></a>";
    }).join("");
  }
  function at(tab) {
    now = tab;
    Array.prototype.forEach.call(nav.children, function (a) { if (a.getAttribute("data-tab") === tab) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
  }
  function show(yes) { nav.hidden = !yes; enter.hidden = yes; document.body.classList.toggle("has-tabs", yes); }
  var known = false, teacher = false; try { known = !!localStorage.getItem("mf-in"); teacher = !!localStorage.getItem("mf-t"); } catch (e) {}
  draw(teacher); at(now); show(known);
  if (window.TgWindow) document.getElementById("bar-staff").hidden = true; // in the bot the staff have /admin
  if (window.Account) Account.info.then(function (i) { if (!i.ok) return; if (i.user && !!i.user.teacher !== teacher) { draw(!!i.user.teacher); at(now); } show(!!i.user); });
  return { at: at };
})();
