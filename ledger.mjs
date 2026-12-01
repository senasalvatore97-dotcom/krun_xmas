const distances = [4, 2, 6, 4, 1, 7, 1, 4, 2, 7, 4, 2, 8, 2, 4, 1, 7, 4, 4, 9, 1, 4, 4, 3, 5];
const targets = [0];
for (const km of distances) targets.push(targets.at(-1) + km * 1000);

const romeDate = new Intl.DateTimeFormat("sv-SE", {timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit"});
export function challengeDay(now) {
  const date = romeDate.format(now);
  if (date < "2026-12-01") return 0;
  if (date > "2026-12-25") return 25;
  return Number(date.slice(-2));
}

export function quota(day) { return targets[day]; }
export function completedDays(balance) {
  const days = [];
  for (let d = 1; d <= 25 && balance >= targets[d]; d++) days.push(d);
  return days;
}

function wholeKilometreMetres(metres) { return Math.floor(metres / 1000) * 1000; }

// Each run contributes only whole kilometres. Daily rows already sum individually rounded runs.
export function addMetres(balance, day, metres) {
  return Math.min(balance + wholeKilometreMetres(metres), quota(day));
}
export function balanceOf(rows) {
  return rows.reduce((balance, row) => addMetres(balance, row.day, row.metres), 0);
}

export async function setupLedger(db) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS kr26_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, runner_id INTEGER NOT NULL REFERENCES kr26_runners(id) ON DELETE CASCADE,
      day INTEGER NOT NULL CHECK(day BETWEEN 1 AND 25), metres INTEGER NOT NULL CHECK(metres > 0),
      uploaded_at INTEGER, image_key TEXT UNIQUE, activity_key TEXT, legacy_stage INTEGER,
      UNIQUE(runner_id, activity_key))`),
    db.prepare(`CREATE TABLE IF NOT EXISTS kr26_run_paces (
      run_id INTEGER PRIMARY KEY REFERENCES kr26_runs(id) ON DELETE CASCADE,
      seconds_per_km INTEGER NOT NULL CHECK(seconds_per_km > 0))`),
    db.prepare(`CREATE INDEX IF NOT EXISTS kr26_runs_in_order ON kr26_runs(runner_id, day, COALESCE(uploaded_at, 0), id)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS kr26_runs_recent ON kr26_runs(uploaded_at DESC, id DESC)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS kr26_recent_removals ON kr26_events(happened DESC, id DESC) WHERE done = 0`),
    db.prepare(`CREATE TABLE IF NOT EXISTS kr26_daily (
      runner_id INTEGER NOT NULL, day INTEGER NOT NULL, metres INTEGER NOT NULL, PRIMARY KEY(runner_id, day))`),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS kr26_add_distance AFTER INSERT ON kr26_runs BEGIN
      INSERT INTO kr26_daily (runner_id, day, metres) VALUES (NEW.runner_id, NEW.day, NEW.metres)
      ON CONFLICT(runner_id, day) DO UPDATE SET metres = metres + excluded.metres;
      END`),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS kr26_remove_distance AFTER DELETE ON kr26_runs BEGIN
      UPDATE kr26_daily SET metres = metres - OLD.metres WHERE runner_id = OLD.runner_id AND day = OLD.day;
      DELETE FROM kr26_daily WHERE runner_id = OLD.runner_id AND day = OLD.day AND metres = 0;
      END`),
    db.prepare("CREATE TABLE IF NOT EXISTS kr26_migrations (name TEXT PRIMARY KEY)")
  ]);
  const migration = "cumulative-distance-v1";
  if (await db.prepare("SELECT name FROM kr26_migrations WHERE name = ?").bind(migration).first()) return;
  // Import one record per historical proof. Bare checkmarks only attest to the stage's nominal km.
  // The marker and import share a transaction, including when two new isolates initialize at once.
  await db.batch([
    db.prepare(`WITH stages AS (SELECT key + 1 AS day, value * 1000 AS metres FROM json_each(?)),
      previous AS (
        SELECT r.id AS runner_id, s.day, COALESCE(
          (SELECT SUM(st.metres) FROM stages st JOIN kr26_recoveries c ON (c.mask & (1 << (st.day-1))) <> 0
           WHERE c.image_key = p.image_key), s.metres) AS metres,
          p.image_key, p.activity_key, d.run_date, d.metres AS actual_metres,
          (SELECT MAX(e.id) FROM kr26_events e WHERE e.runner_id = r.id AND e.day = s.day AND e.done = 1) AS event_id
        FROM kr26_runners r JOIN stages s ON (r.mask & (1 << (s.day-1))) <> 0
        LEFT JOIN kr26_proofs p ON p.runner_id = r.id AND p.day = s.day
        LEFT JOIN kr26_run_details d ON d.image_key = p.image_key
        WHERE NOT EXISTS (SELECT 1 FROM kr26_migrations WHERE name = ?)
        AND (p.image_key IS NOT NULL OR NOT EXISTS (
          SELECT 1 FROM kr26_proofs anchor JOIN kr26_recoveries c ON c.image_key = anchor.image_key
          WHERE anchor.runner_id = r.id AND (c.mask & (1 << (s.day-1))) <> 0)))
      INSERT INTO kr26_runs (runner_id, day, metres, uploaded_at, image_key, activity_key, legacy_stage)
      SELECT old.runner_id, COALESCE(CAST(substr(old.run_date,9,2) AS INTEGER),
        CASE WHEN e.happened IS NULL THEN MIN(old.day, ?)
             ELSE MAX(1, MIN(25, CAST(julianday(date(e.happened/1000,'unixepoch','+1 hour')) - julianday('2026-12-01') AS INTEGER)+1)) END),
        COALESCE(old.actual_metres,old.metres), e.happened, old.image_key, old.activity_key,
        CASE WHEN old.run_date IS NULL THEN old.day END
      FROM previous old LEFT JOIN kr26_events e ON e.id = old.event_id ORDER BY old.runner_id, old.day`)
      .bind(JSON.stringify(distances), migration, Math.max(1, challengeDay(Date.now()))),
    db.prepare("INSERT OR IGNORE INTO kr26_migrations(name) VALUES (?)").bind(migration)
  ]);
}

// Round each saved run before aggregation; the original distances remain available in the diary.
const dailyCredited = "SELECT runner_id, day, SUM(metres - metres % 1000) AS metres FROM kr26_runs";

export function dailyRows(db, id) {
  return db.prepare(dailyCredited + " WHERE runner_id = ? GROUP BY runner_id, day ORDER BY day").bind(id);
}

export async function runnerProfile(db, id) {
  const [runner, entries] = await db.batch([
    db.prepare(`SELECT r.name AS nickname, i.first_name AS firstName, i.last_name AS lastName
      FROM kr26_runners r LEFT JOIN kr26_identities i ON i.runner_id = r.id WHERE r.id = ?`).bind(id),
    db.prepare(`SELECT r.id, r.day, r.metres, r.uploaded_at AS uploadedAt, r.legacy_stage AS legacyStage,
        p.seconds_per_km AS paceSecondsPerKm FROM kr26_runs r LEFT JOIN kr26_run_paces p ON p.run_id = r.id
      WHERE r.runner_id = ? ORDER BY r.day, COALESCE(r.uploaded_at,0), r.id`).bind(id)
  ]);
  if (!runner.results.length) return null;
  let balance = 0;
  const runs = entries.results.map(row => {
    const before = balance;
    balance = addMetres(before, row.day, row.metres);
    const stages = completedDays(balance).slice(completedDays(before).length);
    return {id: row.id, km: (balance-before)/1000, stages, legacyStage: row.legacyStage,
      runDate: row.legacyStage ? null : "2026-12-" + String(row.day).padStart(2,"0"),
      actualMetres: row.legacyStage ? null : row.metres, paceSecondsPerKm: row.paceSecondsPerKm, uploadedAt: row.uploadedAt};
  }).reverse();
  return {...runner.results[0], total: balance / 1000, count: completedDays(balance).length, runs};
}

export async function publicState(db, hash, now) {
  const [list, daily, recent] = await db.batch([
    db.prepare("SELECT id, name, credential = ? AS mine FROM kr26_runners").bind(hash),
    db.prepare(dailyCredited + " GROUP BY runner_id, day ORDER BY runner_id, day"),
    db.prepare(`WITH latest AS (
      SELECT id, runner_id, day, uploaded_at AS happened, 1 AS done, metres FROM kr26_runs WHERE uploaded_at IS NOT NULL
      UNION ALL SELECT id, runner_id, day, happened, 0, 0 FROM kr26_events WHERE done = 0
      ORDER BY happened DESC, id DESC LIMIT 20)
      SELECT e.*, r.name, CASE WHEN e.done = 1 THEN (
        SELECT COALESCE(SUM(a.metres - a.metres % 1000),0) FROM kr26_runs a WHERE a.runner_id = e.runner_id AND a.day = e.day
          AND (COALESCE(a.uploaded_at,0), a.id) < (e.happened, e.id)) ELSE 0 END AS earlier
      FROM latest e JOIN kr26_runners r ON r.id = e.runner_id ORDER BY e.happened DESC, e.id DESC`)
  ]);
  const balances = new Map(), openings = new Map();
  for (const row of daily.results) {
    const before = balances.get(row.runner_id) || 0;
    openings.set(row.runner_id + "/" + row.day, before);
    balances.set(row.runner_id, addMetres(before, row.day, row.metres));
  }
  const today = challengeDay(now);
  let me = null;
  const runners = list.results.map(row => {
    const balance = balances.get(row.id) || 0;
    const days = completedDays(balance);
    const total = balance/1000;
    if (row.mine) me = {id: row.id, name: row.name, total, days, due: quota(today)/1000,
      debt: (quota(today)-balance)/1000, partial: (balance-quota(days.length))/1000};
    return {id: row.id, name: row.name, total, count: days.length};
  });
  runners.sort((a,b) => b.total-a.total || a.name.localeCompare(b.name,"it") || a.id-b.id);
  const events = recent.results.map(e => {
    const opening = openings.get(e.runner_id + "/" + e.day) || 0;
    const remaining = Math.max(0, quota(e.day) - opening - e.earlier);
    return {id: e.id, name: e.name, day: e.day, happened: e.happened, done: Boolean(e.done),
      km: e.done ? Math.min(wholeKilometreMetres(e.metres), remaining)/1000 : null};
  });
  return {today, me, runners, events};
}
