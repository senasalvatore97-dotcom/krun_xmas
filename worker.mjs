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
        day INTEGER NOT NULL, done INTEGER NOT NULL, happened INTEGER NOT NULL)`)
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
async function publicState(db, hash) {
  const [runnerList, recent] = await db.batch([
    db.prepare("SELECT id, name, mask, credential = ? AS mine FROM kr26_runners").bind(hash),
    db.prepare(`SELECT e.id, r.name, e.day, e.done, e.happened
      FROM kr26_events e JOIN kr26_runners r ON r.id = e.runner_id ORDER BY e.id DESC LIMIT 20`)
  ]);
  let me = null;
  const runners = runnerList.results.map(row => {
    const days = completed(row.mask);
    const total = days.reduce((sum, day) => sum + distances[day - 1], 0);
    if (row.mine) me = {id: row.id, name: row.name, days, total};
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

async function handle(request, env) {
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
    const runner = await db.prepare(`SELECT r.name AS nickname, r.mask,
      i.first_name AS firstName, i.last_name AS lastName
      FROM kr26_runners r LEFT JOIN kr26_identities i ON i.runner_id = r.id WHERE r.id = ?`)
      .bind(Number(runnerRoute[1])).first();
    if (!runner) return failure("Runner non trovato.", 404);
    const runs = completed(runner.mask).map(day => ({day, km: distances[day - 1]}));
    return reply({nickname: runner.nickname, firstName: runner.firstName, lastName: runner.lastName,
      total: runs.reduce((sum, run) => sum + run.km, 0), runs});
  }
  if (!["POST", "PUT"].includes(method)) return failure("Operazione non disponibile.", 405);
  if (request.headers.get("Origin") !== url.origin) return failure("Riapri la pagina del club per continuare.", 403);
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
  const match = route.match(/^\/api\/days\/([1-9]|1\d|2[0-5])$/);
  if (!match || method !== "PUT") return failure("Percorso non disponibile.", 404);
  if (!allowedKeys(body, ["done"]) || typeof body.done !== "boolean") return failure("Spunta non valida.", 400);
  const day = Number(match[1]);
  const bit = 1 << (day - 1);
  const target = body.done ? bit : 0;
  // Record only real transitions, atomically with the matching bit update.
  const [transition] = await db.batch([
    db.prepare(`INSERT INTO kr26_events (runner_id, day, done, happened)
      SELECT id, ?, ?, ? FROM kr26_runners WHERE id = ? AND (mask & ?) <> ? RETURNING id`)
      .bind(day, Number(body.done), Date.now(), owner.id, bit, target),
    db.prepare("UPDATE kr26_runners SET mask = ((mask & ?) | ?) WHERE id = ?").bind(~bit, target, owner.id)
  ]);
  return reply({ok: true, changed: transition.results.length > 0});
}

export default {
  async fetch(request, env) {
    try { return await handle(request, env); }
    catch { return failure("Il servizio è momentaneamente occupato. Riprova tra poco.", 503); }
  }
};
