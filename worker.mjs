import {readProof, VerificationError} from "./verification.mjs";

const distances = [4, 2, 6, 4, 1, 7, 1, 4, 2, 7, 4, 2, 8, 2, 4, 1, 7, 4, 4, 9, 1, 4, 4, 3, 5];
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
function completed(mask) {
  return distances.flatMap((km, index) => mask & (1 << index) ? [index + 1] : []);
}
function stageBit(day) { return 1 << (day - 1); }
function kilometres(days) { return days.reduce((sum, day) => sum + distances[day - 1], 0); }

function coveredStages(day, proof, mask) {
  const days = [day];
  let remaining = proof.metres - distances[day - 1] * 1000;
  const lastEligible = Math.min(day - 1, Number(proof.date.slice(-2)));
  for (let previous = lastEligible; previous >= 1; previous--) {
    const metres = distances[previous - 1] * 1000;
    if (!(mask & stageBit(previous)) && metres <= remaining) {
      days.push(previous);
      remaining -= metres;
    }
  }
  return days.reverse();
}

async function publicState(db, hash) {
  const [runnerList, recent, recoveries] = await db.batch([
    db.prepare("SELECT id, name, mask, credential = ? AS mine FROM kr26_runners").bind(hash),
    db.prepare(`SELECT e.id, r.name, e.day, e.done, e.happened
      FROM kr26_events e JOIN kr26_runners r ON r.id = e.runner_id ORDER BY e.id DESC LIMIT 20`),
    db.prepare(`SELECT c.mask FROM kr26_runners r JOIN kr26_proofs p ON p.runner_id = r.id
      JOIN kr26_recoveries c ON c.image_key = p.image_key WHERE r.credential = ?`).bind(hash)
  ]);
  let me = null;
  const runners = runnerList.results.map(row => {
    const days = completed(row.mask);
    const total = kilometres(days);
    if (row.mine) me = {id: row.id, name: row.name, days, total, groups: recoveries.results.map(c => completed(c.mask))};
    return {id: row.id, name: row.name, count: days.length, total};
  });
  runners.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, "it") || a.id - b.id);
  return {me, runners, events: recent.results.map(e => ({...e, km: distances[e.day - 1], done: Boolean(e.done)}))};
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

async function verifyDay(request, env, hash, day, receivedAt) {
  const db = env.DB;
  await setup(db);
  const runner = hash && await db.prepare("SELECT id, mask FROM kr26_runners WHERE credential = ?").bind(hash).first();
  if (!runner) return failure("Accedi per verificare la corsa.", 401);
  const bit = stageBit(day);
  if (runner.mask & bit) return reply({ok: true, changed: false});

  const windowStart = Math.floor(receivedAt / 300000);
  const attempt = await db.prepare(`INSERT INTO kr26_proof_attempts (runner_id, window_start, attempts)
    VALUES (?, ?, 1) ON CONFLICT(runner_id) DO UPDATE SET window_start = excluded.window_start,
    attempts = CASE WHEN window_start = excluded.window_start THEN attempts + 1 ELSE 1 END
    WHERE window_start <> excluded.window_start OR attempts < 12 RETURNING attempts`)
    .bind(runner.id, windowStart).first();
  if (!attempt) return failure("Hai fatto diversi tentativi. Riprova tra qualche minuto.", 429);
  const proof = await readProof(request, env.AI, distances[day - 1], receivedAt);
  // Recalculate from the latest calendar if another upload completes during verification.
  let mask = runner.mask;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (mask & bit) return reply({ok: true, changed: false});
    const days = coveredStages(day, proof, mask);
    const creditMask = days.reduce((bits, d) => bits | stageBit(d), 0);
    const owned = `SELECT p.image_key FROM kr26_proofs p JOIN kr26_runners r ON r.id = p.runner_id
      WHERE p.runner_id = ? AND p.day = ? AND p.image_key = ? AND r.mask = ?`;
    const ownerArgs = [runner.id, day, proof.imageKey, mask];
    const statements = [
      db.prepare(`INSERT INTO kr26_proofs (runner_id, day, image_key, activity_key)
        SELECT id, ?, ?, ? FROM kr26_runners WHERE id = ? AND mask = ?
        ON CONFLICT DO NOTHING RETURNING day`).bind(day, proof.imageKey, proof.activityKey, runner.id, mask),
      db.prepare(`INSERT INTO kr26_run_details (image_key, run_date, metres)
        SELECT image_key, ?, ? FROM (${owned})`).bind(proof.date, proof.metres, ...ownerArgs)
    ];
    if (days.length > 1) {
      statements.push(db.prepare(`INSERT INTO kr26_recoveries (image_key, mask)
        SELECT image_key, ? FROM (${owned})`).bind(creditMask, ...ownerArgs));
    }
    statements.push(
      db.prepare(`INSERT INTO kr26_events (runner_id, day, done, happened)
        SELECT ?, value, 1, ? FROM json_each(?) WHERE EXISTS (${owned})`)
        .bind(runner.id, receivedAt, JSON.stringify(days), ...ownerArgs),
      db.prepare(`UPDATE kr26_runners SET mask = mask | ? WHERE id = ? AND EXISTS (${owned})`)
        .bind(creditMask, runner.id, ...ownerArgs),
      db.prepare("SELECT mask FROM kr26_runners WHERE id = ?").bind(runner.id)
    );
    const batch = await db.batch(statements);
    if (batch[0].results.length) return reply({ok: true, changed: true, days, creditedKm: kilometres(days)});
    const latest = batch.at(-1).results[0].mask;
    if (latest === mask) return failure("Questa corsa è già stata usata per un’altra tappa.", 409);
    mask = latest;
  }
  return failure("Il calendario è cambiato durante la verifica. Riapri la tappa e riprova.", 409);
}

async function handle(request, env) {
  const receivedAt = Date.now();
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
  if (!env.DB) return failure("Il calendario è pronto. Le iscrizioni apriranno appena sarà collegato il database del club.", 503);
  const db = env.DB;
  const route = url.pathname;
  const method = request.method;
  const code = readCookie(request);
  const hash = await credential(code);
  if (method === "GET" && route === "/api/state") {
    await setup(db);
    return reply(await publicState(db, hash));
  }
  const runnerRoute = route.match(/^\/api\/runners\/([1-9]\d{0,14})$/);
  if (method === "GET" && runnerRoute) {
    await setup(db);
    const runnerId = Number(runnerRoute[1]);
    const [profile, proofs] = await db.batch([
      db.prepare(`SELECT r.name AS nickname, r.mask, i.first_name AS firstName, i.last_name AS lastName
        FROM kr26_runners r LEFT JOIN kr26_identities i ON i.runner_id = r.id WHERE r.id = ?`).bind(runnerId),
      db.prepare(`SELECT p.day, c.mask AS creditMask, d.run_date AS runDate, d.metres AS actualMetres,
        (SELECT e.happened FROM kr26_events e WHERE e.runner_id = p.runner_id AND e.day = p.day
         AND e.done = 1 ORDER BY e.id DESC LIMIT 1) AS uploadedAt
        FROM kr26_proofs p LEFT JOIN kr26_run_details d ON d.image_key = p.image_key
        LEFT JOIN kr26_recoveries c ON c.image_key = p.image_key WHERE p.runner_id = ?`).bind(runnerId)
    ]);
    const runner = profile.results[0];
    if (!runner) return failure("Runner non trovato.", 404);
    const byDay = new Map(proofs.results.map(row => [row.day, row]));
    const recovered = proofs.results.reduce((bits, p) => bits | (p.creditMask & ~stageBit(p.day)), 0);
    const days = completed(runner.mask);
    const runs = days.filter(day => !(recovered & stageBit(day))).map(day => {
      const proof = byDay.get(day);
      const stages = proof?.creditMask ? completed(proof.creditMask) : [day];
      return {day, km: kilometres(stages), ...(stages.length > 1 ? {stages} : {}), runDate: proof?.runDate ?? null,
        actualMetres: proof?.actualMetres ?? null, uploadedAt: proof?.uploadedAt ?? null};
    });
    runs.sort((a, b) => (b.runDate || "").localeCompare(a.runDate || "") ||
      (b.uploadedAt ?? 0) - (a.uploadedAt ?? 0) || b.day - a.day);
    return reply({nickname: runner.nickname, firstName: runner.firstName, lastName: runner.lastName,
      total: kilometres(days), count: days.length, runs});
  }
  if (!["POST", "PUT"].includes(method)) return failure("Operazione non disponibile.", 405);
  if (request.headers.get("Origin") !== url.origin) return failure("Riapri la pagina del club per continuare.", 403);
  const dayRoute = route.match(/^\/api\/days\/([1-9]|1\d|2[0-5])$/);
  if (dayRoute && method === "PUT" && request.headers.get("Content-Type") === "image/jpeg") {
    return verifyDay(request, env, hash, Number(dayRoute[1]), receivedAt);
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
  if (!dayRoute || method !== "PUT") return failure("Percorso non disponibile.", 404);
  if ((!allowedKeys(body, ["done"]) && !allowedKeys(body, ["done", "days"])) || typeof body.done !== "boolean") return failure("Spunta non valida.", 400);
  if (body.done) return failure("Per completare una tappa serve il riepilogo della corsa. Ricarica la pagina.", 422);
  const day = Number(dayRoute[1]);
  const bit = stageBit(day);
  const days = body.days ?? [day];
  if (!Array.isArray(days) || !days.includes(day) || days.length > distances.length ||
      days.some(d => !Number.isInteger(d) || d < 1 || d > distances.length) || new Set(days).size !== days.length)
    return failure("Spunta non valida.", 400);
  const expected = days.reduce((mask, d) => mask | stageBit(d), 0);
  // A stale client must never remove other stages without confirming the linked run.
  const currentGroup = `COALESCE((SELECT c.mask FROM kr26_proofs p
    JOIN kr26_recoveries c ON c.image_key = p.image_key WHERE p.runner_id = ? AND (c.mask & ?) <> 0), ?)`;
  const groupArgs = [owner.id, bit, bit];
  const [group, transition] = await db.batch([
    db.prepare(`SELECT ${currentGroup} AS mask, mask & ? AS checked FROM kr26_runners WHERE id = ?`)
      .bind(...groupArgs, bit, owner.id),
    db.prepare(`INSERT INTO kr26_events (runner_id, day, done, happened)
      SELECT r.id, j.value, 0, ? FROM kr26_runners r, json_each(?) j
      WHERE r.id = ? AND (r.mask & (1 << (j.value - 1))) <> 0 AND ${currentGroup} = ? RETURNING day`)
      .bind(receivedAt, JSON.stringify(days), owner.id, ...groupArgs, expected),
    db.prepare(`UPDATE kr26_runners SET mask = mask & ? WHERE id = ? AND ${currentGroup} = ?`)
      .bind(~expected, owner.id, ...groupArgs, expected),
    db.prepare(`DELETE FROM kr26_proofs WHERE runner_id = ? AND ((1 << (day - 1)) & ?) <> 0
      AND ${currentGroup} = ?`).bind(owner.id, expected, ...groupArgs, expected)
  ]);
  if (group.results[0].checked && group.results[0].mask !== expected) return failure("Le tappe collegate sono cambiate. Riapri la casella per confermare.", 409);
  return reply({ok: true, changed: transition.results.length > 0, days: transition.results.map(row => row.day)});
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
