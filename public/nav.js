// Back and Forward: the browser's buttons and keys, and the Back button or swipe of a phone.
// Every screen and every admin page is one entry in the history. An entry knows its place (n),
// the screen before it (prev) and where its registration began (root), so that
//   - a Back button on the page goes back in the history instead of adding to it,
//   - once a seat is reserved or cancelled the finished steps are left behind, not replayed,
//   - an entry that no longer makes sense (a step without its session) opens the nearest one that does.
// Loaded before app.js; uses its state (step, form, adminActiveTab, ...) when called.
var navReady = false; // the first screen after loading takes over the entry the page was opened with
var navMoving = 0; // a move we asked for ourselves is on its way
var navFixing = false; // drawing what Back or Forward asked for
var navAt = null; // the entry on screen
var navScroll = {}; // how far down each entry was

function navKey() {
  if (step !== 99) return String(step);
  return !adminAuthenticated ? "admin" : "admin/" + adminActiveTab + (adminActiveTab === "bot" ? "/" + adminBotSubtab : "");
}
function navHash() {
  return step === 99 ? "#/admin" : step === HISTORY_STEP ? "#/history" : "#step" + step;
}
function navHome(key) {
  return key === "1" || key === "3" || (key === "2" && registrationMode === "regular");
}
function navWrite(how, from, more) {
  navAt = Object.assign({}, from, more, { key: navKey(), step: step, tab: adminActiveTab, sub: adminBotSubtab });
  history[how](navAt, "", navHash());
}
function navGo(by) {
  navMoving = setTimeout(navArrive, 800); // should the browser not answer
  history.go(by);
}
function navArrive() {
  clearTimeout(navMoving);
  navMoving = 0;
  navWrite("replaceState", history.state && history.state.key ? history.state : navAt);
}

// Called by every render: puts the screen into the history when it is a new one.
function syncHistory() {
  if (navMoving) return;
  var key = navKey(), at = history.state && history.state.key ? history.state : null;
  if (at && at.key === key) {
    navAt = at;
    if (location.hash !== navHash()) navWrite("replaceState", at);
    return;
  }
  if (!at) return navWrite("replaceState", navAt ? { n: navAt.n + 1, prev: navAt.key, root: navAt.n + 1 } : { n: 0, prev: "", root: 0 });
  if (!navReady || navFixing || at.key === "admin") return navWrite("replaceState", at);

  var was = at.step, flow = [1, 5, 6, 2, 10];
  if (was !== 99 && step !== 99) {
    if ((step === 3 && flow.indexOf(was) !== -1) || (was === 3 && flow.indexOf(step) !== -1) || was === 10) {
      return at.root < at.n ? navGo(at.root - at.n) : navWrite("replaceState", at);
    }
    if (at.prev === key) return navGo(-1);
    if (step === 3 || STEP_ORDER.indexOf(step) < STEP_ORDER.indexOf(was)) return navWrite("replaceState", at);
  }
  navScroll[at.n] = window.scrollY;
  navWrite("pushState", { n: at.n + 1, prev: at.key, root: navHome(key) ? at.n + 1 : at.root });
}

// The wanted step, or the nearest one that can be shown now.
function navAllowed(want) {
  var reg = getRegistration(), si = SLOTS.find(function (s) { return s.id === form.slot; });
  if (want === HISTORY_STEP) return want;
  if (want === 10) return staleReg ? 10 : homeStep();
  if (want === 3 || want === 4 || want === 7) return reg ? want : homeStep();
  if (reg && !isStaleRegistration(reg)) return want === 5 && reg.examType ? 5 : 3;
  if (registrationMode === "regular") return 2;
  if (want === 5) return si ? 5 : 1;
  if ((want !== 6 && want !== 2) || !si) return 1;
  if (!isMSSession(si.id)) return 2;
  return want === 2 && form.speak ? 2 : 6;
}

window.addEventListener("popstate", function () {
  if (!navReady) return;
  if (navMoving) return navArrive();
  if (navAt) navScroll[navAt.n] = window.scrollY;
  if (step === 2) readFormFromDOM(); // what was typed stays
  peek = null;
  var at = history.state && history.state.key ? history.state : null, m = /^#step(\d+)$/.exec(location.hash);
  navFixing = true;
  try {
    if (at ? at.step === 99 : location.hash === "#/admin") {
      if (at && at.tab) { adminActiveTab = at.tab; adminBotSubtab = at.sub || adminBotSubtab; }
      adminFindText = "";
      enterAdmin();
    } else {
      step = navAllowed(at ? at.step : location.hash === "#/history" ? HISTORY_STEP : m ? Number(m[1]) : homeStep());
      errors = {};
      render();
    }
  } finally { navFixing = false; }
  window.scrollTo(0, (at && navScroll[at.n]) || 0);
});
if ("scrollRestoration" in history) history.scrollRestoration = "manual";

// After loading: a reloaded page, or one come back to from /results, opens where it was.
function navStart() {
  var at = history.state;
  if (!at || !at.key || at.step === 99 || step === 10 || OPENED_ON_HISTORY) return;
  if (at.step === 3 && step !== 3) return; // the ticket shown there was for an earlier test
  step = navAllowed(at.step);
}
