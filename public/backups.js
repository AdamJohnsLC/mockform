// Admin console, "Backups": the dated copies, a copy by hand, and putting one back.
var backups = { list: null, error: "", busy: "", open: "", parts: { registrations: true, results: false, settings: false, accounts: false } };
var BACKUP_PARTS = [
  ["registrations", "Registrations and Telegram links"], ["results", "Results and test history"],
  ["settings", "Dates, sessions and other settings"], ["accounts", "Accounts and question statistics"],
];
async function backupsLoad() {
  try { backups.list = (await adminApi("backups")).backups; backups.error = ""; } catch (e) { backups.error = e.message; }
  render();
}
async function backupsMake() {
  if (backups.busy) return;
  backups.busy = "make"; render();
  try { backups.list = (await adminApi("backups", {})).backups; showToast("Copy made", "success"); } catch (e) { showToast("Not made: " + e.message, "error"); }
  backups.busy = ""; render();
}
function backupsOpen(name) { backups.open = backups.open === name ? "" : name; render(); }
function backupsPart(part, on) { backups.parts[part] = on; render(); }
async function backupsRestore(name) {
  var parts = Object.keys(backups.parts).filter(function (p) { return backups.parts[p]; });
  var b = (backups.list || []).filter(function (x) { return x.name === name; })[0];
  if (!parts.length || !b || backups.busy) return;
  var what = BACKUP_PARTS.filter(function (p) { return backups.parts[p[0]]; }).map(function (p) { return p[1].toLowerCase(); }).join(", ");
  if (!confirm("Put back " + what + " as they were on " + backupWhen(b) + "?\n\nEverything entered in them since then is replaced. A copy of how things are now is made first, so this can be undone.")) return;
  backups.busy = "restore"; render();
  try {
    await adminApi("backups/restore", { name: name, parts: parts });
    backups.open = ""; adminStudents = null;
    showToast("Put back. The copy from just before is at the top of the list", "success");
    await backupsLoad();
  } catch (e) { showToast("Not put back: " + e.message, "error"); }
  backups.busy = ""; render();
}
function backupWhen(b) {
  return new Date(b.at).toLocaleString("en-GB", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Tashkent" });
}
function backupKind(b) { return b.name.indexOf("before-") === 0 ? "Before putting a copy back" : b.name.indexOf("now-") === 0 ? "Made by hand" : "Daily"; }
function renderBackupsHTML() {
  if (!backups.list && !backups.error && backups.busy !== "load") { backups.busy = "load"; setTimeout(function () { backupsLoad().then(function () { backups.busy = ""; render(); }); }, 0); }
  var rows = (backups.list || []).map(function (b) {
    var open = backups.open === b.name;
    return '<li class="bk' + (open ? " open" : "") + '"><div class="bk-row"><div><b>' + esc(backupWhen(b)) + "</b><span>" + backupKind(b) + "</span></div>" +
      "<span>" + b.registrations + " registered, " + b.results + " results, " + b.accounts + " accounts</span>" +
      '<button type="button" class="ro-btn" aria-expanded="' + open + '" onclick="backupsOpen(\'' + esc(b.name) + '\')">' + (open ? "Close" : "Put back…") + "</button></div>" +
      (open ? '<div class="bk-parts"><p>What should be as it was then?</p>' + BACKUP_PARTS.map(function (p) {
        return '<label><input type="checkbox"' + (backups.parts[p[0]] ? " checked" : "") + ' onchange="backupsPart(\'' + p[0] + '\', this.checked)"> ' + p[1] + "</label>";
      }).join("") + '<button type="button" class="ro-btn bk-go"' + (backups.busy || !Object.keys(backups.parts).some(function (p) { return backups.parts[p]; }) ? " disabled" : "") + ' onclick="backupsRestore(\'' + esc(b.name) + '\')">' + (backups.busy === "restore" ? "Putting back…" : "Put this copy back") + "</button></div>" : "") + "</li>";
  }).join("");
  return '<div class="admin-panel"><div class="admin-title">Backups</div>' +
    '<p class="ro-note">A copy of everything is made every night and kept for 35 days.</p>' +
    '<p><button type="button" class="ro-btn" onclick="backupsMake()"' + (backups.busy ? " disabled" : "") + ">" + (backups.busy === "make" ? "Making a copy…" : "Make a copy now") + "</button></p>" +
    (backups.error ? '<div class="err-banner">' + esc(backups.error) + "</div>" : !backups.list ? '<p class="ro-empty">Loading…</p>' : rows ? '<ul class="bk-list">' + rows + "</ul>" : '<p class="ro-empty">No copies yet. The first one is made within an hour.</p>') + "</div>";
}
