(() => {
  "use strict";

  const hero = document.querySelector(".hero");
  const art = hero?.querySelector(".art");
  if (!art || !window.matchMedia || !("IntersectionObserver" in window)) return;

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const sections = document.querySelectorAll(".rules-strip, .score, .calendar > h2, .daygrid, .groupintro, .groupgrid .panel");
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
    heroVisible = entry.isIntersecting;
    scheduleParallax();
  });
  const revealObserver = new IntersectionObserver(entries => {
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
