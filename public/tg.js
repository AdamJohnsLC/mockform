// The person's own page inside Telegram's window. Mobile networks here cut the browser's way to
// this site, Telegram's window gets through. Telegram's signed launch data says who is asking, so
// nobody signs in. In a normal browser this file does nothing. Loaded before everything else.
var TgWindow = (function () {
  "use strict";
  var get = function (k) { try { return sessionStorage.getItem(k) || ""; } catch (e) { return ""; } }, put = function (k, v) { try { sessionStorage.setItem(k, v); } catch (e) {} };
  var p = new URLSearchParams(location.hash.slice(1)), data = p.get("tgWebAppData") || "", all = {};
  if (data) {
    p.forEach(function (v, k) { if (k.indexOf("tgWebApp") === 0) all[k] = v; });
    put("tg-data", data);
    put("__telegram__initParams", JSON.stringify(all)); // where Telegram's own script looks for it
    history.replaceState(null, "", location.pathname + location.search); // the part after "#" is the page's own
  } else data = get("tg-data");
  if (!data) return null;

  var root = document.documentElement, app = function () { return window.Telegram && window.Telegram.WebApp; };
  root.classList.add("in-tg");
  try {
    var bg = JSON.parse(JSON.parse(get("__telegram__initParams")).tgWebAppThemeParams).bg_color;
    if (!localStorage.getItem("theme") && /^#[0-9a-f]{6}$/i.test(bg)) root.dataset.theme = parseInt(bg.slice(1, 3), 16) + parseInt(bg.slice(3, 5), 16) + parseInt(bg.slice(5, 7), 16) < 384 ? "dark" : "light";
  } catch (e) {}

  var s = document.createElement("script");
  s.src = "https://telegram.org/js/telegram-web-app.js"; s.async = true;
  s.onload = function () {
    try {
      app().ready(); app().expand();
      if (!app().isVersionAtLeast("6.1")) return;
      app().BackButton.onClick(function () { if (location.hash.split("/").length === 3) location.hash = ""; else location.href = "/mini"; });
      app().BackButton.show();
    } catch (e) {}
  };
  document.head.appendChild(s);

  // Registering has its own page here, and chats open inside Telegram.
  document.addEventListener("click", function (e) {
    var a = e.target.closest && e.target.closest("a[href]");
    if (!a) return;
    if (a.host === location.host && (a.pathname === "/" || a.pathname === "/register")) { e.preventDefault(); e.stopPropagation(); location.href = "/mini"; }
    else if (a.host === "t.me" && app() && app().openTelegramLink) { e.preventDefault(); e.stopPropagation(); app().openTelegramLink(a.href); }
  }, true);
  return { data: data };
})();
