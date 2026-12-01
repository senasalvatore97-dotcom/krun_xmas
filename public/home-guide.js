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
  link.addEventListener("click", () => {
    stopCountdown();
    guide.showModal();
  });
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

  function dismissed() {
    try { return localStorage.getItem(dismissalKey) === "1"; } catch { return false; }
  }

  let remaining = 20_000;
  let startedAt;
  let timer = null;

  function stopCountdown() {
    clearTimeout(timer);
    timer = null;
    document.removeEventListener("visibilitychange", scheduleGuide);
    document.removeEventListener("close", scheduleGuide, true);
  }

  function canShowGuide() {
    return !document.hidden && !document.querySelector("dialog[open]");
  }

  function scheduleGuide() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
      remaining = Math.max(0, remaining - (performance.now() - startedAt));
    }
    if (!canShowGuide()) return;
    startedAt = performance.now();
    timer = setTimeout(() => {
      timer = null;
      remaining = 0;
      if (!canShowGuide()) return;
      stopCountdown();
      if (!dismissed()) guide.showModal();
    }, Math.max(remaining, 1_000));
  }

  if (!dismissed()) {
    document.addEventListener("visibilitychange", scheduleGuide);
    document.addEventListener("close", scheduleGuide, true);
    scheduleGuide();
  }
})();
