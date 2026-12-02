"use strict";

const $ = id => document.getElementById(id);
const localPreview = window.location?.protocol === "file:";
const dialog = $("dialog");
const cells = Array.from($("days").querySelectorAll("button"));
const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const dateFormatter = new Intl.DateTimeFormat("it-IT", {
  day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome"
});
const runDateFormatter = new Intl.DateTimeFormat("it-IT", {dateStyle: "long", timeZone: "UTC"});
const uploadFormatter = new Intl.DateTimeFormat("it-IT", {dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Rome"});
const runKmFormatter = new Intl.NumberFormat("it-IT", {maximumFractionDigits: 3});
let me = null;
let mode = "join";
let refreshId = 0;
let reading = false;
let writing = false;
let toastTimer;
let signupCode = "";
let publicSignature = null;
let loaded = false;
let proofCell = null;
let selectedRunner = null;
let detailSequence = 0;

function redirectIfNewSiteIsReachable() {
  const source = new URL(window.location.href);
  if (source.hostname !== "krun.sena-salvatore97.workers.dev" ||
      !["/", "/index.html", "/challenge", "/challenge/", "/challenge/index.html"].includes(source.pathname) ||
      source.searchParams.get("recupera") === "1") return;

  // Parking pages return HTML for image requests. Only a decoded K Run logo is a match.
  const destination = new URL("https://krun.it/challenge/");
  const logo = new Image();
  const interaction = new AbortController();
  const cancel = () => interaction.abort();
  for (const event of ["pointerdown", "keydown"]) {
    document.addEventListener(event, cancel, {capture: true, signal: interaction.signal});
  }
  logo.referrerPolicy = "no-referrer";
  logo.onerror = cancel;
  logo.onload = () => {
    const canMove = !interaction.signal.aborted && window.location.href === source.href &&
      !writing && !document.querySelector("dialog[open]");
    cancel();
    if (!canMove || logo.naturalWidth !== 309 || logo.naturalHeight !== 297) return;
    destination.search = source.search;
    destination.hash = source.hash;
    window.location.replace(destination.href);
  };
  logo.src = new URL("assets/krun-mark.png?check=dominio", destination).href;
}

function toast(message) {
  $("toast").textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").textContent = ""; }, 4200);
}
function formatCode(value) {
  return (value.match(/.{1,4}/g) || []).join("-");
}
function newCode() {
  const values = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(values, b => alphabet[b & 31]).join("");
}
async function request(path, method = "GET", data) {
  if (localPreview) throw new Error("Per accedere, apri il sito pubblico del club.");
  const image = data instanceof Blob;
  const options = {method, credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(image ? 90000 : 15000)};
  if (data !== undefined) {
    options.headers = {"Content-Type": image ? data.type : "application/json"};
    options.body = image ? data : JSON.stringify(data);
  }
  let response;
  try { response = await fetch(path, options); }
  catch { throw new Error("Connessione interrotta. Riprova quando torni online."); }
  let payload;
  try { payload = await response.json(); } catch {
    throw new Error("Il sito è online, ma il servizio che salva le corse non risponde. Avvisa il club.");
  }
  if (!response.ok) throw new Error(payload.error || "Richiesta non riuscita. Riprova.");
  return payload;
}
function el(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}
function paintGroup(runners, events) {
  const signature = JSON.stringify([runners, events, me?.id]);
  if (signature === publicSignature) return;
  publicSignature = signature;
  $("people").textContent = runners.length + (runners.length === 1 ? " iscritto" : " iscritti");
  const board = document.createDocumentFragment();
  let pos = 0;
  runners.forEach((runner, i) => {
    if (!i || runner.total !== runners[i - 1].total) pos = i + 1;
    const row = el("li", "runner");
    const button = el("button", "runner-button");
    button.type = "button";
    button.setAttribute("aria-haspopup", "dialog");
    button.setAttribute("aria-label", "Apri la scheda di " + runner.name);
    button.append(el("span", "rank", String(pos).padStart(2, "0")), el("span", "who", runner.name));
    button.addEventListener("click", () => openRunner(runner));
    row.append(button);
    board.append(row);
  });
  if (!runners.length) board.append(el("li", "empty", "La griglia di partenza è aperta. Il primo nome può essere il tuo."));
  $("board").replaceChildren(board);
  const feed = document.createDocumentFragment();
  for (const event of events) {
    const row = el("li", "event");
    const who = el("span", "who", event.name);
    who.append(el("small", "", (event.done ? "Corsa registrata" : "Corsa rimossa") + " · " + event.day + " dic"));
    const time = el("time", "", dateFormatter.format(event.happened).replace(",", " ·"));
    time.dateTime = new Date(event.happened).toISOString();
    row.append(el("span", event.done ? "chip" : "chip undo", event.done ? "+" + runKmFormatter.format(event.km) : "−"), who, time);
    feed.append(row);
  }
  if (!events.length) feed.append(el("li", "empty", "Qui vedrai le corse man mano che il gruppo le segna."));
  $("feed").replaceChildren(feed);
}
const stageList = new Intl.ListFormat("it", {style: "long", type: "conjunction"});
function listStages(days) { return stageList.format(days.map(String)); }

async function loadRunner(id) {
  const requestId = ++detailSequence;
  try {
    const details = await request("./api/runners/" + id);
    if (selectedRunner !== id || requestId !== detailSequence) return;
    $("runner-title").textContent = details.nickname;
    const fullName = [details.firstName, details.lastName].filter(Boolean).join(" ");
    $("runner-fullname").textContent = fullName;
    $("runner-fullname").hidden = !fullName;
    $("runner-km").textContent = runKmFormatter.format(details.total);
    $("runner-count").textContent = details.count ?? details.runs.length;
    const list = document.createDocumentFragment();
    for (const run of details.runs) {
      const row = el("li", "run-detail");
      let stage = runKmFormatter.format(run.km) + " km accreditati";
      if (run.stages.length === 1) stage += " · Tappa " + run.stages[0] + " completata";
      if (run.stages.length > 1) stage += " · Tappe " + listStages(run.stages) + " completate";
      if (run.runDate && Number.isInteger(run.actualMetres)) {
        const heading = el("div", "run-heading");
        const date = el("time", "", runDateFormatter.format(new Date(run.runDate + "T00:00:00Z")));
        date.dateTime = run.runDate;
        const distance = runKmFormatter.format(run.actualMetres / 1000) + " km corsi";
        heading.append(date, el("strong", "", distance));
        row.append(heading, el("span", "run-meta", stage));
      } else {
        row.append(el("strong", "", "Registrazione precedente · Tappa " + run.legacyStage), el("span", "run-meta", stage), el("span", "run-meta", "Data e distanza effettive non disponibili."));
      }
      const seconds = run.paceSecondsPerKm;
      if (Number.isInteger(seconds) && seconds > 0) {
        const pace = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
        row.append(el("span", "run-meta", "Passo medio · " + pace + " min/km"));
      } else {
        row.append(el("span", "run-meta", "Passo medio non disponibile"));
      }
      if (run.uploadedAt != null) {
        const uploaded = el("time", "run-meta", (run.legacyStage ? "Registrata il " : "Caricata il ") + uploadFormatter.format(run.uploadedAt));
        uploaded.dateTime = new Date(run.uploadedAt).toISOString();
        row.append(uploaded);
      }
      if (id === me?.id && !$("runner-account-actions").hidden) {
        const remove = el("button", "textbtn remove-run", "Rimuovi");
        remove.type = "button";
        remove.setAttribute("aria-label", "Rimuovi questa corsa dal diario");
        remove.addEventListener("click", () => removeRun(run.id));
        row.append(remove);
      }
      list.append(row);
    }
    $("runner-runs").replaceChildren(list);
    $("runner-empty").hidden = details.runs.length > 0;
    $("runner-details").hidden = false;
    $("runner-status").textContent = "";
  } catch (error) {
    if (selectedRunner === id && requestId === detailSequence) $("runner-status").textContent = error.message;
  }
}
function openRunner(runner, personal = false) {
  selectedRunner = runner.id;
  $("runner-account-actions").hidden = !personal;
  $("runner-context").textContent = personal ? "IL MIO PROFILO" : "CLASSIFICA";
  $("runner-title").textContent = runner.name;
  $("runner-status").textContent = "Caricamento delle corse…";
  $("runner-details").hidden = true;
  $("runner-dialog").showModal();
  $("runner-close").focus();
  return loadRunner(runner.id);
}
$("runner-close").addEventListener("click", () => $("runner-dialog").close());
$("runner-dialog").addEventListener("close", () => { selectedRunner = null; ++detailSequence; });

const rulesDialog = $("rules-dialog");
$("open-rules").addEventListener("click", () => rulesDialog.showModal());
rulesDialog.addEventListener("click", event => {
  if (event.target === rulesDialog) rulesDialog.close();
});

function paint(data) {
  const previousId = me?.id;
  me = data.me;
  if (previousId !== me?.id && $("runner-dialog").open && !$("runner-account-actions").hidden) {
    $("runner-dialog").close();
  }
  if (previousId !== me?.id && $("proof-dialog").open) $("proof-dialog").close();
  const recovery = $("code-recovery");
  if (recovery) recovery.hidden = !me;
  if (previousId !== me?.id && dialog.open && !$("profile").hidden) {
    $("private-code").textContent = "";
    dialog.close();
  }
  window.updateKRunShare?.(me);
  const km = me?.total || 0;
  const days = new Set(me?.days || []);
  $("km").textContent = runKmFormatter.format(km);
  $("km").classList.toggle("fractional", !Number.isInteger(km));
  const progress = $("progress");
  progress.style.setProperty("--progress-width", km + "%");
  progress.setAttribute("aria-valuenow", String(km));
  $("stages").textContent = days.size + " di 25 tappe completate";
  $("score-name").textContent = me?.name || "La tua corsa";
  let note = "Iscriviti per iniziare a tenere il conto.";
  if (me) {
    note = me.debt ? runKmFormatter.format(me.debt) + " km da recuperare" : "Sei in pari";
    note += " · " + me.due + " km previsti finora";
    if (km === 100) note = "Traguardo raggiunto. Hai completato tutti i 100 km!";
  }
  $("score-note").textContent = note;
  $("account").textContent = me ? "Il mio profilo" : "Accedi";
  $("score-action").textContent = me ? "Il mio codice personale" : "Entra nella challenge";
  $("hero-action").textContent = me ? "Segna la tua corsa" : "Partecipa alla challenge";
  for (const cell of cells) {
    const day = Number(cell.dataset.day);
    const partial = day === days.size + 1 && me?.partial > 0;
    cell.disabled = day > data.today;
    cell.setAttribute("aria-checked", partial ? "mixed" : String(days.has(day)));
    const note = partial ? runKmFormatter.format(me.partial) + " km coperti" : "";
    let label = cell.querySelector(".day-partial");
    if (partial && !label) { label = el("small", "day-partial"); cell.append(label); }
    if (label && label.textContent !== note) label.textContent = note;
    if (!partial && label) label.remove();
    cell.setAttribute("aria-label", day + " dicembre, " + cell.dataset.km + " km" + (note ? ", " + note : ""));
  }
  paintGroup(data.runners, data.events);
}
function markToday() {
  const parts = new Intl.DateTimeFormat("en-GB", {timeZone:"Europe/Rome", year:"numeric", month:"2-digit", day:"2-digit"}).formatToParts(new Date());
  const date = Object.fromEntries(parts.map(p => [p.type, p.value]));
  for (const cell of cells) {
    const today = date.year === "2026" && date.month === "12" && Number(cell.dataset.day) === Number(date.day);
    cell.classList.toggle("today", today);
    if (today) cell.setAttribute("aria-current", "date"); else cell.removeAttribute("aria-current");
  }
}
async function refresh(force = false) {
  if (!force && (reading || writing || document.hidden)) return;
  const id = ++refreshId;
  reading = true;
  try {
    const state = await request("./api/state");
    if (id !== refreshId) return false;
    paint(state);
    if (selectedRunner !== null) void loadRunner(selectedRunner);
    loaded = true;
    markToday();
    $("sync-label").textContent = "Aggiornamento ogni 15 s";
    return true;
  } catch (error) {
    if (id !== refreshId) return false;
    $("sync-label").textContent = "In attesa di connessione";
    if (!loaded) {
      $("board").replaceChildren(el("li", "empty", error.message));
      $("feed").replaceChildren(el("li", "empty", "Nuovo tentativo automatico tra 15 secondi."));
    }
    return false;
  } finally { if (id === refreshId) reading = false; }
}
function show() { if (!dialog.open) dialog.showModal(); }
function entry(which) {
  mode = which;
  const join = which === "join";
  $("profile").hidden = true; $("entry").hidden = false;
  $("form-error").textContent = "";
  $("modal-heading").textContent = join ? "Entra in gara" : "Bentornato in gara";
  $("form-intro").textContent = join
    ? "Scegli il tuo nickname e riceverai un codice personale per rientrare."
    : "Inserisci il codice ricevuto all’iscrizione per ritrovare le tue corse.";
  $("join-fields").hidden = !join;
  $("join-fields").disabled = !join;
  $("login-fields").hidden = join;
  $("login-fields").disabled = join;
  $("legacy-recovery").hidden = window.location.hostname !== "krun.it";
  $("entry-field").value = "";
  $("submit").textContent = join ? "Iscrivimi" : "Accedi al mio calendario";
  $("switch-mode").textContent = join ? "Già in gara? Entra con il tuo codice" : "Prima volta? Iscriviti alla challenge";
  show();
  $(join ? "first-name" : "entry-field").focus();
}
function showProfile(code, welcome = false) {
  $("entry").hidden = true; $("profile").hidden = false;
  $("modal-heading").textContent = welcome ? "Sei in gara!" : "Il tuo codice personale";
  $("private-code").textContent = formatCode(code);
  $("code-status").textContent = "";
  show();
  $("copy").focus();
}
async function recoverCode() {
  if (!me || writing) return;
  const runnerId = me.id;
  const fromProfile = $("runner-dialog").open;
  try {
    const data = await request("./api/code", "POST", {});
    if (me?.id !== runnerId) return;
    if (fromProfile) {
      if (!$("runner-dialog").open || selectedRunner !== runnerId || $("runner-account-actions").hidden) return;
      $("runner-dialog").close();
    }
    showProfile(data.code);
  } catch (error) {
    if (fromProfile && $("runner-dialog").open && selectedRunner === runnerId) {
      $("runner-status").textContent = error.message;
    } else {
      toast(error.message);
      await refresh(true);
    }
  }
}
function joinOrRecoverCode() {
  if (writing) return;
  if (me) return recoverCode();
  entry("join");
}
function goToCalendar() {
  $("calendario").scrollIntoView({block:"start"});
  $("add-run").focus({preventScroll:true});
}
$("hero-action").addEventListener("click", () => me ? goToCalendar() : joinOrRecoverCode());
$("account").addEventListener("click", () => {
  if (writing) return;
  if (me) openRunner(me, true);
  else entry("login");
});
$("runner-code").addEventListener("click", recoverCode);
$("recover-code")?.addEventListener("click", recoverCode);
$("score-action").addEventListener("click", joinOrRecoverCode);
$("switch-mode").addEventListener("click", () => { if (!writing) entry(mode === "join" ? "login" : "join"); });
$("close").addEventListener("click", () => { if (!writing) dialog.close(); });
dialog.addEventListener("cancel", e => { if (writing) e.preventDefault(); });
dialog.addEventListener("close", () => {
  $("private-code").textContent = "";
  for (const id of ["first-name", "last-name", "nickname", "entry-field"]) $(id).value = "";
});
$("finish").addEventListener("click", () => { dialog.close(); goToCalendar(); });
$("copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("private-code").textContent);
    $("code-status").textContent = "Codice copiato.";
  } catch { $("code-status").textContent = "Seleziona il codice qui sopra e copialo."; }
});
function busy(value) {
  writing = value;
  if (value) { ++refreshId; reading = false; }
  for (const id of ["submit", "switch-mode", "logout", "finish", "close", "runner-code", "runner-logout"]) $(id).disabled = value;
}
$("form").addEventListener("submit", async e => {
  e.preventDefault();
  if (writing) return;
  busy(true); $("form-error").textContent = "";
  try {
    if (mode === "join") {
      // Reuse the pending credential if the registration response was lost.
      try { signupCode ||= sessionStorage.getItem("kr26-pending") || ""; } catch {}
      signupCode ||= newCode();
      try { sessionStorage.setItem("kr26-pending", signupCode); } catch {}
      await request("./api/join", "POST", {
        firstName: $("first-name").value.trim(),
        lastName: $("last-name").value.trim(),
        nickname: $("nickname").value.trim(),
        code: signupCode
      });
      const saved = signupCode;
      signupCode = "";
      try { sessionStorage.removeItem("kr26-pending"); } catch {}
      await refresh(true);
      showProfile(saved, true);
    } else {
      await request("./api/login", "POST", {code:$("entry-field").value.trim()});
      if (await refresh(true)) {
        dialog.close(); goToCalendar(); toast("Hai ritrovato il tuo calendario.");
      } else {
        $("form-error").textContent = "Accesso riuscito. Riprova per caricare il calendario.";
      }
    }
  } catch (error) { $("form-error").textContent = error.message; }
  finally { busy(false); }
});
async function logout() {
  if (writing) return;
  busy(true);
  try {
    await request("./api/logout", "POST", {});
    loaded = false; publicSignature = null;
    paint({me:null,runners:[],events:[]});
    dialog.close();
    await refresh(true); toast("Hai effettuato l’uscita.");
  } catch (error) {
    if (dialog.open) $("code-status").textContent = error.message;
    else if ($("runner-dialog").open) $("runner-status").textContent = error.message;
    else toast(error.message);
  } finally { busy(false); }
}
$("logout").addEventListener("click", logout);
$("runner-logout").addEventListener("click", logout);
function celebrate(cell) {
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const burst = el("span", "confetti");
  burst.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 10; i++) burst.append(el("i"));
  cell.append(burst);
  setTimeout(() => burst.remove(), 950);
}
const proofDialog = $("proof-dialog");
const proofFile = $("proof-file");
const proofPick = $("proof-pick");
const proofStatus = $("proof-status");

function openProof(cell) {
  proofCell = cell;
  $("proof-stage").textContent = "DIARIO DELLE CORSE";
  proofStatus.textContent = "";
  proofPick.textContent = "Scegli screenshot";
  proofDialog.showModal();
  proofPick.focus();
}
$("proof-close").addEventListener("click", () => { if (!writing) proofDialog.close(); });
proofDialog.addEventListener("cancel", e => { if (writing) e.preventDefault(); });
proofDialog.addEventListener("close", () => { proofFile.value = ""; proofCell = null; });
proofPick.addEventListener("click", () => proofFile.click());

async function prepareImage(file) {
  if (file.size > 20 * 1024 * 1024) throw new Error("L’immagine è troppo grande. Ritaglia il riepilogo e riprova.");
  const url = URL.createObjectURL(file);
  const canvas = document.createElement("canvas");
  try {
    const img = new Image();
    img.src = url;
    try { await img.decode(); } catch { throw new Error("Scegli uno screenshot in formato PNG, JPEG o WebP."); }
    const scale = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d", {alpha: false});
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", .9));
    if (!blob) throw new Error("Non riesco ad aprire l’immagine. Scegli un altro screenshot.");
    return blob;
  } finally { canvas.width = canvas.height = 0; URL.revokeObjectURL(url); }
}

async function removeRun(id) {
  if (writing || !window.confirm("Rimuovere questa corsa dal diario e ricalcolare i tuoi progressi?")) return;
  busy(true);
  try {
    await request("./api/runs/" + id + "/remove", "POST", {});
    await refresh(true);
    if ($("runner-dialog").open && selectedRunner === me?.id) await loadRunner(me.id);
  } catch (error) { $("runner-status").textContent = error.message; }
  finally { busy(false); }
}

async function saveRun(image) {
  const result = await request("./api/runs", "POST", image);
  proofDialog.close();
  if (!await refresh(true)) { toast("Corsa salvata. Il contatore si aggiornerà alla riconnessione."); return; }
  if (!result.changed) { toast(result.paceAdded ? "Passo medio aggiunto alla corsa nel diario." : "Questa corsa è già nel tuo diario."); return; }
  if (!result.creditedKm) { toast("Corsa salvata. Il totale dei km accreditati resta invariato."); return; }
  const last = result.days.at(-1);
  if (last) celebrate(cells[last - 1]);
  const message = ["Corsa verificata", "+" + runKmFormatter.format(result.creditedKm) + " km"];
  if (me?.total === 100) message.push("Traguardo raggiunto!");
  else if (result.days.length) message.push(result.days.length === 1 ? "Tappa " + last + " completata" : result.days.length + " tappe completate");
  toast(message.join(" · "));
}

proofFile.addEventListener("change", async () => {
  const file = proofFile.files[0];
  const cell = proofCell;
  proofFile.value = "";
  if (!file || !cell || writing || !me) return;
  busy(true);
  proofPick.disabled = $("proof-close").disabled = true;
  proofStatus.classList.remove("form-error");
  proofStatus.textContent = "Controllo data e distanza…";
  cell.setAttribute("aria-busy", "true");
  try {
    await saveRun(await prepareImage(file));
  } catch (error) {
    proofStatus.classList.add("form-error");
    proofStatus.textContent = error.message;
    proofPick.textContent = "Scegli un altro screenshot";
    await refresh(true);
  } finally {
    busy(false);
    proofPick.disabled = $("proof-close").disabled = false;
    cell.removeAttribute("aria-busy");
    if (proofDialog.open) proofPick.focus();
  }
});

$("add-run").addEventListener("click", () => {
  if (writing) return;
  if (me) openProof($("add-run")); else entry("join");
});
$("days").addEventListener("click", e => {
  const cell = e.target.closest("button[data-day]");
  if (!cell || writing || cell.disabled) return;
  if (!me) { entry("join"); return; }
  if (cell.getAttribute("aria-checked") === "true") openRunner(me, true);
  else openProof(cell);
});
// Highlight the mobile shortcut for the section currently in view.
if (typeof window.matchMedia === "function") {
  const links = Array.from(document.querySelectorAll(".dock a"));
  const sections = links.map(link => document.getElementById(link.hash.slice(1)));
  function markSection() {
    // Use the same top inset as native anchor navigation, allowing for subpixel rounding.
    const line = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) + 2;
    let active = null;
    for (const section of sections) {
      if (section.getBoundingClientRect().top <= line) active = section;
    }
    const last = sections[sections.length - 1];
    if (last.getBoundingClientRect().top < window.innerHeight &&
        window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 3) active = last;
    for (const link of links) {
      if (active && link.hash === "#" + active.id) link.setAttribute("aria-current", "location");
      else link.removeAttribute("aria-current");
    }
  }
  let frame = 0;
  function scheduleMark() {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; markSection(); });
  }
  const mobile = window.matchMedia("(max-width: 750px)");
  function layoutChange() {
    window.removeEventListener("scroll", scheduleMark);
    window.removeEventListener("resize", scheduleMark);
    if (mobile.matches) {
      window.addEventListener("scroll", scheduleMark, {passive:true});
      window.addEventListener("resize", scheduleMark);
      scheduleMark();
    }
  }
  mobile.addEventListener("change", layoutChange);
  layoutChange();
}
markToday();
if (localPreview) {
  $("sync-label").textContent = "Anteprima locale";
  $("board").replaceChildren(el("li", "empty", "La classifica è disponibile sul sito pubblico del club."));
  $("feed").replaceChildren(el("li", "empty", "Le attività del gruppo appariranno qui sul sito pubblico."));
} else {
  redirectIfNewSiteIsReachable();
  refresh(true);
  setInterval(() => refresh(), 15000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  window.addEventListener("online", () => refresh());
}
