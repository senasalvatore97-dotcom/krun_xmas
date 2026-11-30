(() => {
  "use strict";

  const openButton = document.getElementById("share-progress");
  const dialog = document.getElementById("share-dialog");
  const frame = dialog.querySelector(".share-frame");
  const preview = document.getElementById("share-preview");
  const download = document.getElementById("share-download");
  const nativeButton = document.getElementById("share-native");
  const status = document.getElementById("share-status");
  const tip = document.getElementById("share-tip");

  let runner = null;
  let generation = 0;
  let imageURL = "";
  let shareFile = null;

  function clearCard() {
    generation++;
    preview.hidden = true;
    preview.removeAttribute("src");
    preview.alt = "";
    download.hidden = true;
    download.removeAttribute("href");
    nativeButton.hidden = true;
    tip.hidden = true;
    status.textContent = "";
    frame.setAttribute("aria-busy", "false");
    shareFile = null;
    if (imageURL) URL.revokeObjectURL(imageURL);
    imageURL = "";
  }

  function enableNativeShare(blob, filename) {
    if (!navigator.share || !navigator.canShare || typeof File !== "function") return;
    try {
      const file = new File([blob], filename, { type: "image/png" });
      if (navigator.canShare({ files: [file] })) {
        shareFile = file;
        nativeButton.hidden = false;
      }
    } catch {
      // The PNG download is available independently of native sharing.
    }
  }

  async function generateCard() {
    clearCard();
    const version = generation;
    const { nickname, km, stages } = runner;
    frame.setAttribute("aria-busy", "true");
    status.textContent = "Preparazione della Story…";

    try {
      const canvas = document.createElement("canvas");
      await window.renderKRunStory(canvas, { nickname, km, stages });
      if (version !== generation || !dialog.open) return;
      const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
      if (version !== generation || !dialog.open) return;
      if (!blob) throw new Error("Immagine non disponibile");

      const slug = nickname.normalize("NFKD").toLowerCase()
        .replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
      const filename = "k-run-" + (slug || "runner") + "-" + km + "km.png";
      imageURL = URL.createObjectURL(blob);
      preview.alt = "Story di " + nickname + ", " + km + " km su 100 e " + stages + " tappe su 25.";
      preview.src = imageURL;
      if (preview.decode) await preview.decode();
      if (version !== generation || !dialog.open) return;

      preview.hidden = false;
      download.href = imageURL;
      download.download = filename;
      download.hidden = false;
      enableNativeShare(blob, filename);
      tip.hidden = false;
      frame.setAttribute("aria-busy", "false");
      status.textContent = "";
    } catch {
      if (version !== generation || !dialog.open) return;
      clearCard();
      status.textContent = "Non siamo riusciti a preparare la Story. Chiudi e riprova.";
    }
  }

  window.updateKRunShare = function (me) {
    const next = me ? { id: me.id, nickname: me.name, km: me.total, stages: me.days.length } : null;
    if (next && runner && next.id === runner.id && next.nickname === runner.nickname &&
        next.km === runner.km && next.stages === runner.stages) return;
    const sameRunner = next && runner && next.id === runner.id;
    runner = next;
    if (!dialog.open) return;
    if (sameRunner) generateCard();
    else {
      clearCard();
      dialog.close();
    }
  };

  openButton.addEventListener("click", () => {
    if (!runner) {
      document.getElementById("hero-action").click();
      return;
    }
    dialog.showModal();
    generateCard();
  });

  nativeButton.addEventListener("click", async () => {
    const file = shareFile;
    if (!file) return;
    try {
      await navigator.share({ files: [file] });
    } catch (error) {
      if (error.name !== "AbortError" && shareFile === file && dialog.open) {
        status.textContent = "Puoi salvare l’immagine con «Scarica la Story».";
      }
    }
  });

  dialog.addEventListener("click", event => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", () => {
    if (!dialog.open) clearCard();
  });
})();
