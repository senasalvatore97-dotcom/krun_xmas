(() => {
  "use strict";
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/i.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  if (!ios || standalone || window.self !== window.top) return;

  const guide = document.getElementById("home-guide");
  const link = document.getElementById("open-home-guide");
  if (typeof guide.showModal !== "function") return;
  const dismissalKey = "krun-home-guide-dismissed";
  const safari = /Version\/.*Safari\//.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|Instagram|FBAN|FBAV/i.test(ua);
  document.getElementById("home-guide-browser").hidden = safari;
  link.hidden = false;
  link.addEventListener("click", () => guide.showModal());
  function rememberDismissal() {
    try { localStorage.setItem(dismissalKey, "1"); } catch { /* Storage is optional. */ }
  }
  guide.addEventListener("submit", rememberDismissal);
  guide.addEventListener("cancel", rememberDismissal);
  guide.addEventListener("click", event => {
    if (event.target === guide) {
      rememberDismissal();
      guide.close();
    }
  });

  function showOnVisit() {
    if (document.hidden || document.querySelector("dialog[open]")) return;
    try { if (localStorage.getItem(dismissalKey)) return; } catch { /* Private browsing. */ }
    guide.showModal();
  }
  if (document.hidden) {
    document.addEventListener("visibilitychange", showOnVisit, {once: true});
  } else {
    showOnVisit();
  }
})();
