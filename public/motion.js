(() => {
  "use strict";

  const hero = document.querySelector(".hero");
  const art = hero?.querySelector(".art");
  if (!art || !window.matchMedia || !("IntersectionObserver" in window)) return;

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const sections = document.querySelectorAll("[data-scroll-reveal], .rules-strip, .score, .calendar > h2, .daygrid .day, .groupintro, .groupgrid .panel");
  let frame = 0;
  let heroVisible = false;

  function paintParallax() {
    frame = 0;
    if (!heroVisible || document.hidden || reducedMotion.matches) return;
    const bounds = hero.getBoundingClientRect();
    const progress = Math.max(0, Math.min(1, -bounds.top / Math.max(1, bounds.height)));
    art.style.setProperty("--track-drift", (progress * 54).toFixed(1) + "px");
    art.style.setProperty("--mark-drift", (progress * 24).toFixed(1) + "px");
  }

  function scheduleParallax() {
    if (!frame && heroVisible && !document.hidden) frame = requestAnimationFrame(paintParallax);
  }

  const heroObserver = new IntersectionObserver(([entry]) => {
    heroVisible = entry.isIntersecting && !reducedMotion.matches;
    art.classList.toggle("is-racing", heroVisible);
    scheduleParallax();
  });
  const revealObserver = new IntersectionObserver(entries => {
    const tiles = entries.filter(entry => entry.isIntersecting && entry.target.matches(".day"));
    if (tiles.length) {
      // Stagger the visible batch from left to right, regardless of the mobile column count.
      const grid = tiles[0].target.parentElement.getBoundingClientRect();
      const top = Math.min(...tiles.map(entry => entry.boundingClientRect.top));
      for (const {target, boundingClientRect: rect} of tiles) {
        const across = (rect.left - grid.left) / Math.max(1, grid.width);
        const delay = Math.min(400, Math.round(across * 290 + (rect.top - top) * .3));
        target.style.setProperty("--day-delay", delay + "ms");
      }
    }
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const section = entry.target;
      revealObserver.unobserve(section);
      if (!reducedMotion.matches) section.classList.add("krun-revealed");
    }
  }, {rootMargin: "0px 0px -12px 0px"});

  function updateMotion() {
    if (reducedMotion.matches) {
      window.removeEventListener("scroll", scheduleParallax);
      window.removeEventListener("resize", scheduleParallax);
      document.removeEventListener("visibilitychange", scheduleParallax);
      heroObserver.disconnect();
      revealObserver.disconnect();
      cancelAnimationFrame(frame);
      frame = 0;
      heroVisible = false;
      art.classList.remove("is-racing");
      art.style.removeProperty("--track-drift");
      art.style.removeProperty("--mark-drift");
      return;
    }
    heroObserver.observe(hero);
    for (const section of sections) {
      if (!section.classList.contains("krun-revealed")) revealObserver.observe(section);
    }
    window.addEventListener("scroll", scheduleParallax, {passive: true});
    window.addEventListener("resize", scheduleParallax);
    document.addEventListener("visibilitychange", scheduleParallax);
  }

  reducedMotion.addEventListener?.("change", updateMotion);
  updateMotion();
})();
