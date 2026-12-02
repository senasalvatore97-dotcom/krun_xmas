import {readProof, VerificationError} from "./verification.mjs";
import {setupLedger, balanceOf, completedDays, dailyRows, publicState, runnerProfile} from "./ledger.mjs";

const cookieName = "__Host-krun26";
const encoder = new TextEncoder();
const codePattern = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{24}$/;
const initialized = new WeakSet();

async function setup(db) {
  if (!initialized.has(db)) {
    await db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS kr26_runners (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE,
        credential TEXT NOT NULL UNIQUE, mask INTEGER NOT NULL DEFAULT 0)`),
      db.prepare(`CREATE TABLE IF NOT EXISTS kr26_identities (
        runner_id INTEGER PRIMARY KEY REFERENCES kr26_runners(id) ON DELETE CASCADE,
        first_name TEXT NOT NULL, last_name TEXT NOT NULL)`),
      db.prepare(`CREATE TABLE IF NOT EXISTS kr26_events (
        id INTEGER PRIMARY KEY, runner_id INTEGER NOT NULL REFERENCES kr26_runners(id),
        day INTEGER NOT NULL, done INTEGER NOT NULL, happened INTEGER NOT NULL)`),
      db.prepare(`CREATE TABLE IF NOT EXISTS kr26_proofs (
        runner_id INTEGER NOT NULL REFERENCES kr26_runners(id) ON DELETE CASCADE,
        day INTEGER NOT NULL, image_key TEXT NOT NULL UNIQUE, activity_key TEXT,
        PRIMARY KEY (runner_id, day), UNIQUE (runner_id, activity_key))`),
      db.prepare(`CREATE TABLE IF NOT EXISTS kr26_run_details (
        image_key TEXT PRIMARY KEY REFERENCES kr26_proofs(image_key) ON DELETE CASCADE,
        run_date TEXT NOT NULL, metres INTEGER NOT NULL CHECK (metres > 0))`),
      db.prepare(`CREATE TABLE IF NOT EXISTS kr26_recoveries (
        image_key TEXT PRIMARY KEY REFERENCES kr26_proofs(image_key) ON DELETE CASCADE,
        mask INTEGER NOT NULL CHECK (mask > 0))`),
      db.prepare(`CREATE INDEX IF NOT EXISTS kr26_completed_events
        ON kr26_events(runner_id, day, id DESC) WHERE done = 1`),
      db.prepare(`CREATE TABLE IF NOT EXISTS kr26_proof_attempts (
        runner_id INTEGER PRIMARY KEY REFERENCES kr26_runners(id) ON DELETE CASCADE,
        window_start INTEGER NOT NULL, attempts INTEGER NOT NULL)`)
    ]);
    await setupLedger(db);
    initialized.add(db);
  }
}

function reply(data, status = 200, extra = {}) {
  return Response.json(data, {status, headers: {
    "X-KRun-API": "2026-12-runner", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer", ...extra
  }});
}
const failure = (message, status) => reply({error: message}, status);

function normalizedCode(value) {
  return typeof value === "string" ? value.replace(/[\s-]/g, "").toUpperCase() : "";
}
async function credential(code) {
  if (!codePattern.test(code)) return "";
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(code));
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, "0")).join("");
}
function cookie(code) {
  return {"Set-Cookie": cookieName + "=" + code + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=" + (code ? 15552000 : 0)};
}
function readCookie(request) {
  const part = (request.headers.get("Cookie") || "").split(/;\s*/).find(x => x.startsWith(cookieName + "="));
  return part?.slice(cookieName.length + 1) || "";
}
function allowedKeys(body, keys) {
  return body !== null && typeof body === "object" && !Array.isArray(body) &&
    Object.keys(body).length === keys.length && keys.every(key => Object.hasOwn(body, key));
}

function normalizedText(value) {
  return typeof value === "string" ? value.normalize("NFKC").trim().replace(/\s+/gu, " ") : "";
}
function validPersonalName(value) {
  return [...value].length <= 80 && /^[\p{L}][\p{L}\p{M} .’'ʼ·‐‑-]*$/u.test(value);
}

async function verifyRun(request, env, hash, receivedAt) {
  const db = env.DB;
  await setup(db);
  const runner = hash && await db.prepare("SELECT id FROM kr26_runners WHERE credential = ?").bind(hash).first();
  if (!runner) return failure("Accedi per verificare la corsa.", 401);
  const windowStart = Math.floor(receivedAt / 300000);
  const attempt = await db.prepare(`INSERT INTO kr26_proof_attempts (runner_id, window_start, attempts)
    VALUES (?, ?, 1) ON CONFLICT(runner_id) DO UPDATE SET window_start = excluded.window_start,
    attempts = CASE WHEN window_start = excluded.window_start THEN attempts + 1 ELSE 1 END
    WHERE window_start <> excluded.window_start OR attempts < 12 RETURNING attempts`)
    .bind(runner.id, windowStart).first();
  if (!attempt) return failure("Hai fatto diversi tentativi. Riprova tra qualche minuto.", 429);
  const proof = await readProof(request, env.AI, receivedAt);
  const day = Number(proof.date.slice(-2));
  const [previous, inserted, savedPace, next, existing] = await db.batch([
    dailyRows(db, runner.id),
    db.prepare(`INSERT INTO kr26_runs (runner_id, day, metres, uploaded_at, image_key, activity_key)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id`)
      .bind(runner.id, day, proof.metres, receivedAt, proof.imageKey, proof.activityKey),
    db.prepare(`INSERT INTO kr26_run_paces (run_id, seconds_per_km)
      SELECT id, ? FROM kr26_runs WHERE runner_id = ? AND image_key = ? AND ? IS NOT NULL
      ON CONFLICT(run_id) DO NOTHING RETURNING run_id`).bind(proof.paceSeconds, runner.id, proof.imageKey, proof.paceSeconds),
    dailyRows(db, runner.id),
    db.prepare("SELECT id FROM kr26_runs WHERE runner_id = ? AND image_key = ?").bind(runner.id, proof.imageKey)
  ]);
  if (!inserted.results.length) {
    if (savedPace.results.length) return reply({ok: true, changed: false, paceAdded: true});
    if (existing.results.length) return reply({ok: true, changed: false});
    return failure("Questa corsa è già stata registrata.", 409);
  }
  const before = balanceOf(previous.results), after = balanceOf(next.results);
  return reply({ok: true, changed: true, creditedKm: (after-before)/1000,
    days: completedDays(after).slice(completedDays(before).length)});
}

async function handle(request, env) {
  const receivedAt = Date.now();
  const url = new URL(request.url);
  const mount = "/challenge";
  const mounted = url.pathname === mount || url.pathname.startsWith(mount + "/");
  const legacy = url.hostname === "krun.sena-salvatore97.workers.dev";
  const read = request.method === "GET" || request.method === "HEAD";
  const home = ["/", "/index.html", mount, mount + "/", mount + "/index.html"].includes(url.pathname);
  if (legacy && read && home && env.REDIRECT_LEGACY === "true" && url.searchParams.get("recupera") !== "1") {
    return Response.redirect("https://krun.it/challenge/" + url.search, 302);
  }
  if (url.hostname === "krun.it" && !mounted) {
    if (url.pathname === "/index.html" && read) {
      url.pathname = "/";
      return Response.redirect(url.href, 308);
    }
    if (url.pathname === "/") url.pathname = "/club/";
    else if (read && url.pathname === "/favicon.ico") url.pathname = "/assets/krun-track.ico";
    else if (read && url.pathname === "/apple-touch-icon.png") url.pathname = "/assets/krun-track-180.png";
    else if (!url.pathname.startsWith("/club/")) {
      return new Response("Pagina non trovata.", {status: 404});
    }
    return env.ASSETS.fetch(new Request(url, request));
  }
  if (read && (url.pathname === mount || url.pathname === mount + "/index.html")) {
    url.pathname = mount + "/";
    return Response.redirect(url.href, 308);
  }
  const route = mounted ? url.pathname.slice(mount.length) || "/" : url.pathname;
  if (!route.startsWith("/api/")) {
    if (!mounted) return env.ASSETS.fetch(request);
    url.pathname = route;
    return env.ASSETS.fetch(new Request(url, request));
  }
  if (!env.DB) return failure("Il calendario è pronto. Le iscrizioni apriranno appena sarà collegato il database del club.", 503);
  const db = env.DB;
  const method = request.method;
  const code = readCookie(request);
  const hash = await credential(code);
  if (method === "GET" && route === "/api/state") {
    await setup(db);
    return reply(await publicState(db, hash, receivedAt));
  }
  const runnerRoute = route.match(/^\/api\/runners\/([1-9]\d{0,14})$/);
  if (method === "GET" && runnerRoute) {
    await setup(db);
    const profile = await runnerProfile(db, Number(runnerRoute[1]));
    return profile ? reply(profile) : failure("Runner non trovato.", 404);
  }
  if (!["POST", "PUT"].includes(method)) return failure("Operazione non disponibile.", 405);
  if (request.headers.get("Origin") !== url.origin) return failure("Riapri la pagina del club per continuare.", 403);
  const dayRoute = route.match(/^\/api\/days\/([1-9]|1\d|2[0-5])$/);
  if (((route === "/api/runs" && method === "POST") || (dayRoute && method === "PUT")) && request.headers.get("Content-Type") === "image/jpeg") {
    return verifyRun(request, env, hash, receivedAt);
  }
  if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) return failure("Formato non valido.", 415);
  if (Number(request.headers.get("Content-Length")) > 2048) return failure("Richiesta troppo grande.", 413);
  const reader = request.body?.getReader();
  if (!reader) return failure("Richiesta incompleta.", 400);
  const decoder = new TextDecoder();
  let length = 0, raw = "";
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    length += chunk.value.byteLength;
    if (length > 2048) { await reader.cancel(); return failure("Richiesta troppo grande.", 413); }
    raw += decoder.decode(chunk.value, {stream: true});
  }
  let body;
  try { body = JSON.parse(raw + decoder.decode()); } catch { return failure("Formato non valido.", 400); }
  if (method === "POST" && route === "/api/logout") return reply({ok: true}, 200, cookie(""));
  await setup(db);
  if (method === "POST" && route === "/api/join") {
    if (!allowedKeys(body, ["firstName", "lastName", "nickname", "code"]))
      return failure("Per iscriverti servono nome, cognome e nickname. Se vedi un solo campo, ricarica la pagina.", 400);
    const firstName = normalizedText(body.firstName);
    const lastName = normalizedText(body.lastName);
    const nickname = normalizedText(body.nickname).replace(/^@/u, "");
    if (!validPersonalName(firstName)) return failure("Controlla il nome (massimo 80 caratteri).", 400);
    if (!validPersonalName(lastName)) return failure("Controlla il cognome (massimo 80 caratteri).", 400);
    if ([...nickname].length > 32 || !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} .'’_-]*$/u.test(nickname))
      return failure("Scegli un nickname di massimo 32 caratteri, iniziando con una lettera o un numero.", 400);
    const next = normalizedCode(body.code);
    const key = await credential(next);
    if (!key) return failure("Riprova l’iscrizione.", 400);
    // The existing public display name is the nickname for both old and new runners.
    const nameKey = nickname.toLocaleLowerCase("it");
    const [, , existing] = await db.batch([
      db.prepare("INSERT INTO kr26_runners (name, name_key, credential) VALUES (?, ?, ?) ON CONFLICT DO NOTHING")
        .bind(nickname, nameKey, key),
      db.prepare(`INSERT INTO kr26_identities (runner_id, first_name, last_name)
        SELECT id, ?, ? FROM kr26_runners WHERE name_key = ? AND credential = ?
        ON CONFLICT(runner_id) DO NOTHING`).bind(firstName, lastName, nameKey, key),
      db.prepare(`SELECT r.id FROM kr26_runners r JOIN kr26_identities i ON i.runner_id = r.id
        WHERE r.name_key = ? AND r.credential = ? AND i.first_name = ? AND i.last_name = ?`)
        .bind(nameKey, key, firstName, lastName)
    ]);
    if (!existing.results.length) return failure("Questo nickname è già in gara. Scegline un altro oppure entra con il tuo codice personale.", 409);
    return reply({ok: true}, 200, cookie(next));
  }
  if (method === "POST" && route === "/api/login") {
    if (!allowedKeys(body, ["code"])) return failure("Inserisci il tuo codice personale.", 400);
    const next = normalizedCode(body.code);
    const key = await credential(next);
    const profile = key && await db.prepare("SELECT id FROM kr26_runners WHERE credential = ?").bind(key).first();
    if (!profile) return failure("Il codice non corrisponde a un profilo. Controlla di averlo copiato per intero.", 401);
    return reply({ok: true}, 200, cookie(next));
  }
  const owner = hash && await db.prepare("SELECT id FROM kr26_runners WHERE credential = ?").bind(hash).first();
  if (!owner) return failure("Accedi per aggiornare il tuo calendario.", 401);
  if (method === "POST" && route === "/api/code" && allowedKeys(body, [])) return reply({code});
  const removeRoute = route.match(/^\/api\/runs\/([1-9]\d{0,14})\/remove$/);
  if (removeRoute && method === "POST" && allowedKeys(body, [])) {
    const id = Number(removeRoute[1]);
    const [, removed] = await db.batch([
      db.prepare(`INSERT INTO kr26_events (runner_id,day,done,happened)
        SELECT runner_id, day, 0, ? FROM kr26_runs WHERE id = ? AND runner_id = ?`).bind(receivedAt, id, owner.id),
      db.prepare("DELETE FROM kr26_runs WHERE id = ? AND runner_id = ? RETURNING id").bind(id, owner.id)
    ]);
    return reply({ok: true, changed: Boolean(removed.results.length)});
  }
  if (dayRoute) return failure("Ricarica la pagina. Puoi registrare una corsa dal calendario o rimuoverla dal tuo diario.", 422);
  return failure("Percorso non disponibile.", 404);
}

export default {
  async fetch(request, env) {
    try { return await handle(request, env); }
    catch (error) {
      if (error instanceof VerificationError) return failure(error.message, error.status);
      return failure("Il servizio è momentaneamente occupato. Riprova tra poco.", 503);
    }
  }
};
