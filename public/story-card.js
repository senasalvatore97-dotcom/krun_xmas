(() => {
  "use strict";

  const WIDTH = 1080;
  const HEIGHT = 1920;
  const EDGE = 80;
  const PAPER = "#f4f3f1";
  const SILVER = "#c5c6c8";
  const RED = "#ff4354";
  const FONT = 'Archivo, "Helvetica Neue", Arial, sans-serif';
  let logoPromise;

  function getLogo() {
    if (!logoPromise) {
      logoPromise = new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => {
          logoPromise = null;
          reject(new Error("Il logo non è ancora disponibile. Riprova tra un momento."));
        };
        image.src = new URL("./assets/krun-lockup.png", document.baseURI).href;
      });
    }
    return logoPromise;
  }

  function write(ctx, value, x, baseline, size, weight, color, maxWidth) {
    ctx.fillStyle = color;
    ctx.font = weight + " " + size + "px " + FONT;
    if (maxWidth && ctx.measureText(value).width > maxWidth) {
      size = Math.floor(size * maxWidth / ctx.measureText(value).width);
      ctx.font = weight + " " + size + "px " + FONT;
    }
    ctx.fillText(value, x, baseline);
  }

  function hairline(ctx, y) {
    ctx.fillStyle = "#49494b";
    ctx.fillRect(EDGE, y, WIDTH - 2 * EDGE, 2);
  }

  function drawBend(ctx) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 871, WIDTH, 432);
    ctx.clip();
    ctx.translate(540, 1085);
    ctx.rotate(-0.41);

    // One banked turn, drawn as concentric lanes. The rails bleed off the paper.
    const chrome = ctx.createLinearGradient(-480, 210, 510, -155);
    chrome.addColorStop(0, "#404146");
    chrome.addColorStop(0.32, "#77797b");
    chrome.addColorStop(0.55, "#eeeeed");
    chrome.addColorStop(0.74, "#797b7c");
    chrome.addColorStop(1, "#bdbfc0");
    const racingRed = ctx.createLinearGradient(-460, 0, 410, 0);
    racingRed.addColorStop(0, "#941a30");
    racingRed.addColorStop(0.62, "#ff354d");
    racingRed.addColorStop(1, "#ff7476");

    const bendX = 180;
    for (let lane = 0; lane < 11; lane++) {
      const radius = 90 + lane * 17;
      ctx.beginPath();
      ctx.moveTo(-920, -radius);
      ctx.lineTo(bendX, -radius);
      ctx.arc(bendX, 0, radius, -Math.PI / 2, Math.PI / 2);
      ctx.lineTo(-920, radius);
      const accentLane = lane === 5;
      ctx.strokeStyle = accentLane ? racingRed : chrome;
      ctx.lineWidth = accentLane ? 12 : (lane === 0 || lane === 10 ? 5 : 2);
      ctx.globalAlpha = accentLane || lane === 0 || lane === 10 ? 1 : 0.65;
      ctx.stroke();
    }
    ctx.restore();
  }

  function motto(km) {
    if (km === 100) return ["100 chilometri.", "Il mio regalo di Natale."];
    if (km >= 75) return ["Il traguardo", "è sempre più vicino."];
    if (km >= 50) return ["Ho fatto strada.", "E corro ancora."];
    if (km > 0) return ["Un chilometro", "alla volta."];
    return ["Si parte", "da qui."];
  }

  window.renderKRunStory = async function renderKRunStory(canvas, {nickname, km, stages}) {
    const [logo] = await Promise.all([
      getLogo(),
      document.fonts ? Promise.all([document.fonts.load("500 32px Archivo"), document.fonts.load("900 120px Archivo")]).catch(() => {}) : undefined
    ]);
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Impossibile creare la card su questo dispositivo.");

    const total = Math.min(100, Math.max(0, Number(km) || 0));
    const count = Math.min(25, Math.max(0, Math.round(Number(stages) || 0)));
    const name = String(nickname).trim().replace(/^@/u, "");

    const backdrop = ctx.createLinearGradient(0, 0, WIDTH * 0.68, HEIGHT);
    backdrop.addColorStop(0, "#0b0b0d");
    backdrop.addColorStop(0.48, "#242427");
    backdrop.addColorStop(0.81, "#101012");
    backdrop.addColorStop(1, "#0a0a0c");
    ctx.fillStyle = backdrop;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);

    ctx.drawImage(logo, EDGE, 190, 216, 216 * logo.naturalHeight / logo.naturalWidth);
    ctx.textAlign = "right";
    write(ctx, "100 KM ENTRO NATALE", WIDTH - EDGE, 240, 33, 850, PAPER);
    write(ctx, "01–25 DIC 2026", WIDTH - EDGE, 280, 25, 500, SILVER);
    ctx.textAlign = "left";
    hairline(ctx, 330);

    write(ctx, "@" + name, EDGE, 419, 58, 700, PAPER, WIDTH - 2 * EDGE);
    write(ctx, "CHILOMETRI ACCREDITATI", EDGE + 2, 546, 28, 700, SILVER);

    const digits = total.toLocaleString("it-IT", {maximumFractionDigits: 3});
    write(ctx, digits, EDGE - 9, 815, 340, 900, PAPER, WIDTH - 2 * EDGE - 180);
    const unitX = EDGE + ctx.measureText(digits).width + 13;
    write(ctx, "KM", unitX, 813, 106, 850, RED);
    drawBend(ctx);

    const right = WIDTH - EDGE;
    write(ctx, "TAPPE COMPLETATE", EDGE, 1382, 26, 650, SILVER);
    ctx.textAlign = "right";
    write(ctx, count + " / 25", right, 1382, 30, 750, PAPER);
    ctx.textAlign = "left";
    const gap = 6;
    const segmentWidth = (right - EDGE - 24 * gap) / 25;
    for (let index = 0; index < 25; index++) {
      ctx.fillStyle = index < count ? RED : "#454549";
      ctx.fillRect(EDGE + index * (segmentWidth + gap), 1406, segmentWidth, 8);
    }

    const lines = motto(total);
    write(ctx, lines[0], EDGE - 2, 1528, 77, 800, PAPER, right - EDGE);
    write(ctx, lines[1], EDGE - 2, 1606, 77, 800, PAPER, right - EDGE);
    hairline(ctx, 1658);
    write(ctx, "@k_runsquad", EDGE, 1714, 29, 650, SILVER);
    return canvas;
  };
})();
