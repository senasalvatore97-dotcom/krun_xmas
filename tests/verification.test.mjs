import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {checkActivity} from "../verification.mjs";
import worker from "../worker.mjs";
import {challengeDay, setupLedger} from "../ledger.mjs";

const fields = {sport: "run", distance: "4,04 km", date: "today", start: "12:39", duration: 1276};
const midnightInRome = Date.parse("2026-12-01T23:05:00Z");
test("dates use the Italian day at upload; only the challenge period counts", () => {
  const date = label => checkActivity({...fields, date: label}, midnightInRome).date;
  assert.equal(date("today"), "2026-12-02");
  assert.equal(date("Ieri"), "2026-12-01");
  assert.equal(date("12-01"), "2026-12-01");
  assert.equal(date("2026-12-01"), "2026-12-01");
  for (const label of [null, "Day 1", "2026-11-30", "2026-12-26", "2026-12-03"]) {
    assert.throws(() => date(label));
  }
  assert.throws(() => checkActivity({...fields, date: "yesterday"}, Date.parse("2026-12-01T19:00:00Z")));
});

test("distance uses activity totals and supports km, miles and metres", () => {
  const parse = distance => checkActivity({...fields, distance}, midnightInRome);
  assert.equal(parse("4,04 km").metres, 4040);
  assert.equal(parse("2.50 mi").metres, 4023);
  assert.equal(parse("4000 m").metres, 4000);
  assert.equal(parse("0,001 km").metres, 1);
  for (const distance of ["0 km", "0.001 m", "5:15 /km", "100k for Xmas", null, "4"]) {
    assert.throws(() => parse(distance));
  }
  assert.throws(() => checkActivity({...fields, sport: "walk"}, midnightInRome));
});

test("optional summary pace keeps seconds and normalizes miles to min/km", () => {
  const parse = pace => checkActivity({...fields, pace}, midnightInRome).paceSeconds;
  assert.equal(parse("5:15 /km"), 315);
  assert.equal(parse("5′05″ min/km"), 305);
  assert.equal(parse("8:27 /mi"), 315);
  for (const pace of [null, undefined, "5:15", "5:72 /km", "0:00 /km", "12 km/h", "21 m 16 s"]) {
    assert.equal(parse(pace), null);
  }
});

class LocalD1 {
  sqlite = new DatabaseSync(":memory:");
  prepare(sql) {
    const bound = args => ({
      bind: (...values) => bound(values),
      first: () => this.sqlite.prepare(sql).get(...args),
      all: () => ({results: this.sqlite.prepare(sql).all(...args)})
    });
    return bound([]);
  }
  batch(statements) {
    this.sqlite.exec("BEGIN");
    try {
      const result = statements.map(s => s.all());
      this.sqlite.exec("COMMIT");
      return result;
    } catch (error) { this.sqlite.exec("ROLLBACK"); throw error; }
  }
}

function client(env, nickname = "runner", code = "A".repeat(24)) {
  const origin = "https://club.test";
  let cookie = "";
  const send = async (path, method, data, image = false) => {
    const headers = {origin, cookie, "Content-Type": image ? "image/jpeg" : "application/json"};
    return worker.fetch(new Request(origin + path, {method, headers,
      body: image ? Uint8Array.from([255, 216, 255, data]) : JSON.stringify(data)}), env);
  };
  const upload = (byte = 0) => send("/api/runs", "POST", byte, true);
  const remove = id => send("/api/runs/" + id + "/remove", "POST", {});
  const getProfile = async () => (await worker.fetch(new Request(origin + "/api/runners/1"), env)).json();
  const join = async () => {
    const response = await send("/api/join", "POST", {firstName: "Ada", lastName: "Rossi", nickname, code});
    assert.equal(response.status, 200);
    cookie = response.headers.get("set-cookie").split(";")[0];
  };
  const getState = async () => (await worker.fetch(new Request(origin + "/api/state", {headers: {cookie}}), env)).json();
  return {send, upload, remove, getProfile, join, getState};
}

function fixture(t, today = "2026-12-25") {
  let date = today;
  t.mock.method(Date, "now", () => Date.parse(date + "T12:00:00Z"));
  const db = new LocalD1();
  t.after(() => db.sqlite.close());
  let transcript = fields;
  let reads = 0;
  const env = {DB: db, AI: {run: async () => { reads++; return {response: transcript}; }}};
  const user = client(env);
  const set = (day, distance, pace = null) => { transcript = {...fields, date: day, distance, pace}; };
  const submit = async (day, distance, byte) => {
    set(day, distance);
    const response = await user.upload(byte);
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result;
  };
  return {...user, db, env, submit, set, reads: () => reads, setToday: d => { date = d; }};
}

test("several short runs fill the oldest day first, retain partial stages and cap at the activity date", async t => {
  const f = fixture(t, "2026-12-02");
  assert.equal((await f.upload()).status, 401);
  assert.equal(f.reads(), 0);
  await f.join();
  assert.equal((await f.send("/api/days/2", "PUT", {done: true})).status, 422);
  assert.deepEqual(await f.submit("2026-12-02", "1.25 km", 1), {ok: true, changed: true, days: [], creditedKm: 1});
  assert.deepEqual(await f.submit("2026-12-02", "3,75 km", 2), {ok: true, changed: true, days: [1], creditedKm: 3});
  let state = await f.getState();
  assert.equal(state.me.debt, 2);
  assert.equal(state.me.partial, 0);
  assert.equal(state.me.total, 4);
  assert.equal(state.me.due, 6);
  assert.equal(state.runners[0].total, 4);
  assert.deepEqual((await f.submit("2026-12-02", "10 km", 3)).days, [2]);
  assert.deepEqual(await (await f.upload(3)).json(), {ok: true, changed: false});
  assert.equal((await f.upload(4)).status, 409);
  const profile = await f.getProfile();
  assert.equal(profile.runs.length, 3);
  assert.equal(profile.runs[0].actualMetres, 10000);
  assert.equal(profile.runs[0].km, 2);
  assert.equal(profile.total, 6);
  assert.equal(profile.count, 2);
  assert.equal((await f.submit("2026-12-02", "100 km", 5)).creditedKm, 0);
  f.setToday("2026-12-03");
  state = await f.getState();
  assert.equal(state.me.debt, 6);
  assert.equal(state.me.total, 6);
  assert.equal(state.me.partial, 0);
  assert.deepEqual(state.me.days, [1,2]);
  assert.equal((await f.submit("2026-12-03", "6 km", 6)).creditedKm, 6);
  f.set("2026-12-04", "100 km");
  assert.equal((await f.upload(7)).status, 422);
});

test("each run is rounded down before daily aggregation, including previously saved runs", async t => {
  const f = fixture(t, "2026-12-04");
  await f.join();
  await f.submit("2026-12-01", "4,04 km", 1);
  let state = await f.getState();
  assert.equal(state.me.total, 4);
  assert.equal(state.me.partial, 0);
  assert.deepEqual(state.me.days, [1]);
  assert.equal(state.events[0].km, 4);
  await f.submit("2026-12-02", "0,99 km", 2);
  assert.equal((await f.submit("2026-12-02", "1,99 km", 3)).creditedKm, 1);
  state = await f.getState();
  assert.equal(state.me.total, 5);
  assert.equal(state.me.partial, 1);
  assert.deepEqual(state.me.days, [1]);
  // Simulate a run already stored by the old release, with its original exact metres.
  f.db.prepare("INSERT INTO kr26_runs(runner_id, day, metres, uploaded_at) VALUES (1,3,4500,?)").bind(Date.now()).first();
  state = await f.getState();
  assert.equal(state.me.total, 9);
  assert.equal(state.me.debt, 7);
  assert.equal(state.me.partial, 3);
  assert.equal(state.runners[0].total, 9);
  assert.equal(state.events.reduce((sum, e) => sum + e.km, 0), 9);
  const profile = await f.getProfile();
  assert.equal(profile.total, 9);
  assert.deepEqual(profile.runs.map(r => [r.actualMetres, r.km]), [[4500,4],[1990,1],[990,0],[4040,4]]);
  await f.remove(profile.runs[0].id);
  assert.equal((await f.getState()).me.total, 5);
});

test("pace belongs to one diary entry and re-reading the same screenshot can fill a missing pace only once", async t => {
  const f = fixture(t);
  await f.join();
  f.set("2026-12-01", "4,04 km", "5:15 /km");
  assert.equal((await f.upload(1)).status, 200);
  f.set("2026-12-02", "2 km");
  assert.equal((await f.upload(2)).status, 200);
  const readPaces = async () => (await f.getProfile()).runs.map(r => [r.actualMetres, r.paceSecondsPerKm]);
  assert.deepEqual(await readPaces(), [[2000, null], [4040, 315]]);
  const before = (await f.getState()).me;
  f.set("2026-12-02", "2 km", "6:04 /km");
  assert.deepEqual(await (await f.upload(2)).json(), {ok: true, changed: false, paceAdded: true});
  assert.deepEqual(await readPaces(), [[2000, 364], [4040, 315]]);
  assert.deepEqual((await f.getState()).me, before);
  f.set("2026-12-02", "2 km", "6:14 /km");
  assert.deepEqual(await (await f.upload(2)).json(), {ok: true, changed: false});
  assert.deepEqual(await readPaces(), [[2000, 364], [4040, 315]]);
  assert.doesNotMatch(JSON.stringify(await f.getState()), /paceSeconds/);
  const [last] = (await f.getProfile()).runs;
  await f.remove(last.id);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM kr26_run_paces").first().n, 1);
  assert.deepEqual(await readPaces(), [[4040, 315]]);
});

test("a long run clears up to 100 km when due, including a partial stage at 30 km", async t => {
  const f = fixture(t);
  await f.join();
  f.set("2026-12-03", "100 km");
  // Even an older client tapping December 25 cannot advance past the real run date.
  const early = await (await f.send("/api/days/25", "PUT", 7, true)).json();
  assert.equal(early.creditedKm, 12);
  assert.deepEqual(early.days, [1,2,3]);
  const id = (await f.getProfile()).runs[0].id;
  await f.remove(id);
  assert.equal((await f.submit("2026-12-15", "30 km", 8)).creditedKm, 30);
  const state = await f.getState();
  assert.equal(state.me.days.at(-1), 8);
  assert.equal(state.me.partial, 1);
  await f.remove((await f.getProfile()).runs[0].id);
  const all = await f.submit("2026-12-25", "100 km", 9);
  assert.equal(all.days.length, 25);
  assert.equal(all.creditedKm, 100);
  assert.equal((await f.getState()).me.debt, 0);
  assert.equal((await f.getProfile()).runs.length, 1);
});

test("out of order uploads, retries, concurrent runs and owner-only corrections produce the same balance", async t => {
  const f = fixture(t, "2026-12-04");
  await f.join();
  await f.submit("2026-12-03", "10 km", 1);
  const late = await f.submit("2026-12-01", "30 km", 2);
  assert.equal(late.creditedKm, 2); // 4 on day 1 and 8 on day 3.
  const profile = await f.getProfile();
  assert.deepEqual(profile.runs.map(r => [r.runDate,r.km]), [["2026-12-03",8],["2026-12-01",4]]);
  const older = profile.runs[1].id;
  const other = client(f.env, "Secondo", "B".repeat(24));
  await other.join();
  assert.equal((await other.upload(2)).status, 409);
  assert.equal((await (await other.remove(older)).json()).changed, false);
  assert.equal((await f.getState()).me.total, 12);
  await f.remove(older);
  assert.equal((await f.getState()).me.total, 10);
  assert.equal((await f.getProfile()).runs[0].km, 10);
  assert.equal((await (await f.remove(older)).json()).changed, false);
  f.set("2026-12-04", "1.501 km");
  const together = await Promise.all([f.upload(3), f.upload(3)]);
  const results = await Promise.all(together.map(r => r.json()));
  assert.deepEqual(results.map(r => r.changed).sort(), [false,true]);
  assert.equal((await f.getState()).me.total, 11);
  assert.doesNotMatch(JSON.stringify((await f.getState()).events), /actualMetres|image_key/);
  assert.equal((await f.submit("2026-12-03", "2 km", 4)).creditedKm, 2);
  assert.equal((await f.getState()).me.total, 13);
});

test("existing verified, grouped and undated results migrate once and use the same date ceilings", async t => {
  const f = fixture(t);
  await f.join();
  // Recreate the state immediately before the cumulative ledger was introduced.
  f.db.sqlite.exec(`DELETE FROM kr26_migrations;
    INSERT INTO kr26_proofs VALUES (1,3,'screenshot','activity'),(1,4,'undated','unknown');
    INSERT INTO kr26_run_details VALUES ('screenshot','2026-12-02',10000);
    INSERT INTO kr26_recoveries VALUES ('screenshot',7);
    UPDATE kr26_runners SET mask = 1 | 2 | 4 | 8 | 16 WHERE id = 1;`);
  const ts = Date.parse("2026-12-04T10:00:00Z");
  f.db.sqlite.prepare("INSERT INTO kr26_events (runner_id,day,done,happened) VALUES (1,3,1,?),(1,4,1,?)").run(ts,ts);
  await Promise.all([setupLedger(f.db),setupLedger(f.db)]);
  const p = await f.getProfile();
  assert.equal(p.runs.length, 3);
  const verified = p.runs.find(r => r.actualMetres !== null);
  assert.deepEqual([verified.actualMetres,verified.km,verified.uploadedAt], [10000,6,ts]);
  assert.equal(p.runs.filter(r => r.legacyStage).length, 2);
  assert.equal(p.total, 11);
  await f.remove(verified.id);
  await setupLedger(f.db);
  assert.equal((await f.getProfile()).runs.length, 2);
  assert.equal((await f.getState()).me.total, 5);
});

test("the calendar opens and closes on Italian midnight", () => {
  const day = iso => challengeDay(Date.parse(iso));
  assert.equal(day("2026-11-30T22:59:59Z"),0);
  assert.equal(day("2026-11-30T23:00:00Z"),1);
  assert.equal(day("2026-12-01T22:59:59Z"),1);
  assert.equal(day("2026-12-01T23:00:00Z"),2);
  assert.equal(day("2027-01-01T12:00:00Z"),25);
});
