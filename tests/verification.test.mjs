import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {checkActivity} from "../verification.mjs";
import worker from "../worker.mjs";

const fields = {sport: "run", distance: "4,04 km", date: "today", start: "12:39", duration: 1276};
const midnightInRome = Date.parse("2026-12-01T23:05:00Z");
test("dates use the Italian day at upload; only the challenge period counts", () => {
  const date = label => checkActivity({...fields, date: label}, 4, midnightInRome).date;
  assert.equal(date("today"), "2026-12-02");
  assert.equal(date("Ieri"), "2026-12-01");
  assert.equal(date("12-01"), "2026-12-01");
  assert.equal(date("2026-12-01"), "2026-12-01");
  for (const label of [null, "Day 1", "2026-11-30", "2026-12-26", "2026-12-03"]) {
    assert.throws(() => date(label));
  }
  assert.throws(() => checkActivity({...fields, date: "yesterday"}, 4, Date.parse("2026-12-01T19:00:00Z")));
});

test("distance uses activity totals and supports km, miles and metres", () => {
  const parse = distance => checkActivity({...fields, distance}, 4, midnightInRome);
  assert.equal(parse("4,04 km").metres, 4040);
  assert.equal(parse("2.50 mi").metres, 4023);
  assert.equal(parse("4000 m").metres, 4000);
  for (const distance of ["3,99 km", "5:15 /km", "100k for Xmas", null, "4"]) {
    assert.throws(() => parse(distance));
  }
  assert.throws(() => checkActivity({...fields, sport: "walk"}, 4, midnightInRome));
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

function client(env) {
  const origin = "https://club.test";
  let cookie = "";
  const send = async (path, method, data, image = false) => {
    const headers = {origin, cookie, "Content-Type": image ? "image/jpeg" : "application/json"};
    return worker.fetch(new Request(origin + path, {method, headers,
      body: image ? Uint8Array.from([255, 216, 255, data]) : JSON.stringify(data)}), env);
  };
  const upload = (day, byte = 0) => send("/api/days/" + day, "PUT", byte, true);
  const getProfile = async () => (await worker.fetch(new Request(origin + "/api/runners/1"), env)).json();
  const join = async () => {
    const response = await send("/api/join", "POST", {firstName: "Ada", lastName: "Rossi", nickname: "runner", code: "A".repeat(24)});
    assert.equal(response.status, 200);
    cookie = response.headers.get("set-cookie").split(";")[0];
  };
  const getState = async () => (await worker.fetch(new Request(origin + "/api/state", {headers: {cookie}}), env)).json();
  return {send, upload, getProfile, join, getState};
}

test("only verified runs change the score, with atomic deduplication, retry and undo", async t => {
  t.mock.method(Date, "now", () => midnightInRome);
  const db = new LocalD1();
  t.after(() => db.sqlite.close());
  let readCount = 0;
  let transcript = fields;
  const env = {DB: db, AI: {run: async () => {
    readCount++;
    return {choices: [{message: {content: JSON.stringify(transcript)}}]};
  }}};
  const {send, upload, getProfile, join} = client(env);
  assert.equal((await upload(1)).status, 401);
  assert.equal(readCount, 0);
  await join();
  assert.equal((await send("/api/days/1", "PUT", {done: true})).status, 422);
  assert.equal((await upload(3)).status, 422); // 6 km required.
  transcript = {...fields, sport: "ride"};
  assert.equal((await upload(1)).status, 422);
  transcript = {...fields, distance: "5,125 km", date: "yesterday"};
  assert.deepEqual(await (await upload(1)).json(), {ok: true, changed: true, days: [1], creditedKm: 4});
  assert.deepEqual(await (await upload(1)).json(), {ok: true, changed: false});
  assert.equal((await upload(4)).status, 409);
  assert.equal((await upload(4, 1)).status, 409); // Different screenshot of the same run.
  const firstRun = {day: 1, km: 4, runDate: "2026-12-01", actualMetres: 5125, uploadedAt: midnightInRome};
  assert.deepEqual((await getProfile()).runs, [firstRun]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM kr26_events").first().n, 1);
  assert.equal((await send("/api/days/1", "PUT", {done: false})).status, 200);
  assert.deepEqual((await getProfile()).runs, []);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM kr26_run_details").first().n, 0);
  assert.equal((await upload(4, 1)).status, 200);
  assert.equal(db.prepare("SELECT mask FROM kr26_runners").first().mask, 8);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM kr26_proofs").first().n, 1);
  const publicState = await worker.fetch(new Request("https://club.test/api/state"), env);
  const state = await publicState.json();
  assert.equal(state.runners[0].total, 4);
  assert.equal(state.events[0].km, 4);
  assert.doesNotMatch(JSON.stringify(state), /runDate|actualMetres|uploadedAt/);
  transcript = {...fields, distance: "5,10 km", date: "today"};
  assert.equal((await upload(2, 2)).status, 200);
  const profile = await getProfile();
  assert.equal(profile.total, 6);
  assert.deepEqual(profile.runs, [
    {day: 2, km: 2, runDate: "2026-12-02", actualMetres: 5100, uploadedAt: midnightInRome},
    {...firstRun, day: 4}
  ]);
  // An older verified run has an upload event; a manual check never had a screenshot.
  db.sqlite.exec("DELETE FROM kr26_run_details; UPDATE kr26_runners SET mask = mask | 1 WHERE id = 1");
  const legacy = await getProfile();
  assert.deepEqual(legacy.runs.find(run => run.day === 4),
    {day: 4, km: 4, runDate: null, actualMetres: null, uploadedAt: midnightInRome});
  assert.deepEqual(legacy.runs.find(run => run.day === 1),
    {day: 1, km: 4, runDate: null, actualMetres: null, uploadedAt: null});
});

test("catch-up credits whole missing stages once and records one actual run", async t => {
  const uploadedAt = Date.parse("2026-12-07T10:00:00Z");
  t.mock.method(Date, "now", () => uploadedAt);
  const db = new LocalD1();
  t.after(() => db.sqlite.close());
  let transcript = {...fields, distance: "12 km", date: "2026-12-03"};
  const env = {DB: db, AI: {run: async () => ({response: transcript})}};
  const {join, send, upload, getState, getProfile} = client(env);
  await join();
  assert.deepEqual(await (await upload(3)).json(), {ok: true, changed: true, days: [1, 2, 3], creditedKm: 12});
  let state = await getState();
  assert.deepEqual(state.me.groups, [[1, 2, 3]]);
  assert.equal(state.runners[0].total, 12);
  assert.equal(state.events.length, 3);
  assert.deepEqual(state.me.days, [1, 2, 3]);
  const profile = await getProfile();
  assert.equal(profile.count, 3);
  assert.deepEqual(profile.runs, [{day: 3, stages: [1, 2, 3], km: 12, actualMetres: 12000, runDate: "2026-12-03", uploadedAt}]);
  assert.equal((await upload(4, 1)).status, 409);
  assert.equal((await send("/api/days/2", "PUT", {done: false})).status, 409);
  assert.equal((await send("/api/days/2", "PUT", {done: false, days: [1, 2, 3, 4]})).status, 409);
  assert.deepEqual((await getState()).me.days, [1, 2, 3]);
  assert.equal((await send("/api/days/2", "PUT", {done: false, days: [1, 2, 3]})).status, 200);
  const retry = await send("/api/days/2", "PUT", {done: false, days: [1, 2, 3]});
  assert.deepEqual(await retry.json(), {ok: true, changed: false, days: []});
  assert.equal((await getProfile()).runs.length, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM kr26_recoveries").first().n, 0);
  assert.equal((await getState()).me.total, 0);

  transcript = {...fields, distance: "10 km", date: "2026-12-02"};
  assert.deepEqual(await (await upload(2, 2)).json(), {ok: true, changed: true, days: [1, 2], creditedKm: 6});
  assert.equal((await getProfile()).runs[0].actualMetres, 10000);
  assert.equal((await getState()).me.total, 6);
  transcript = {...fields, distance: "6 km", date: "2026-12-03"};
  assert.deepEqual(await (await upload(3, 3)).json(), {ok: true, changed: true, days: [3], creditedKm: 6});
  state = await getState();
  assert.equal(state.me.total, 12);
  assert.equal((await getProfile()).runs.length, 2);
  assert.equal((await send("/api/days/1", "PUT", {done: false, days: [1, 2]})).status, 200);
  assert.deepEqual((await getState()).me.days, [3]);

  // A late upload only backfills up to the activity date. Its remainder does not carry forward.
  transcript = {...fields, distance: "24 km", date: "2026-12-02"};
  assert.deepEqual(await (await upload(6, 4)).json(), {ok: true, changed: true, days: [1, 2, 6], creditedKm: 13});
  assert.deepEqual((await getState()).me.days, [1, 2, 3, 6]);
  assert.equal((await send("/api/days/6", "PUT", {done: false, days: [1, 2, 6]})).status, 200);
  // 3.999 km remaining: skip completed day 3 and too-long day 4, pay for day 2 only.
  transcript = {...fields, distance: "4,999 km", date: "2026-12-05"};
  assert.deepEqual(await (await upload(5, 5)).json(), {ok: true, changed: true, days: [2, 5], creditedKm: 3});
  assert.deepEqual((await getState()).me.days, [2, 3, 5]);
});

test("overlapping uploads recalculate from the committed calendar without reading either screenshot twice", async t => {
  t.mock.method(Date, "now", () => Date.parse("2026-12-05T10:00:00Z"));
  const db = new LocalD1();
  t.after(() => db.sqlite.close());
  let release, reading;
  const gate = new Promise(resolve => { release = resolve; });
  const firstReading = new Promise(resolve => { reading = resolve; });
  let calls = 0;
  const env = {DB: db, AI: {run: async () => {
    calls++;
    if (calls === 1) {
      reading();
      await gate;
      return {response: {...fields, distance: "12 km"}};
    }
    return {response: {...fields, distance: "2 km"}};
  }}};
  const {join, upload, getState, getProfile} = client(env);
  await join();
  const first = upload(3);
  await firstReading;
  assert.equal((await upload(2, 1)).status, 200);
  release();
  assert.deepEqual(await (await first).json(), {ok: true, changed: true, days: [1, 3], creditedKm: 10});
  assert.equal(calls, 2);
  assert.equal((await getState()).me.total, 12);
  assert.deepEqual((await getState()).me.groups, [[1, 3]]);
  assert.equal((await getProfile()).runs.length, 2);
});
