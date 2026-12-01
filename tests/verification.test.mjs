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
  let cookie = "";
  const origin = "https://club.test";
  const send = async (path, method, data, image = false) => {
    const headers = {origin, cookie, "Content-Type": image ? "image/jpeg" : "application/json"};
    return worker.fetch(new Request(origin + path, {method, headers,
      body: image ? Uint8Array.from([255, 216, 255, data]) : JSON.stringify(data)}), env);
  };
  const upload = (day, byte = 0) => send("/api/days/" + day, "PUT", byte, true);
  const getProfile = async () => (await worker.fetch(new Request(origin + "/api/runners/1"), env)).json();
  assert.equal((await upload(1)).status, 401);
  assert.equal(readCount, 0);
  const join = await send("/api/join", "POST", {firstName: "Ada", lastName: "Rossi", nickname: "runner", code: "A".repeat(24)});
  cookie = join.headers.get("set-cookie").split(";")[0];
  assert.equal((await send("/api/days/1", "PUT", {done: true})).status, 422);
  assert.equal((await upload(3)).status, 422); // 6 km required.
  transcript = {...fields, sport: "ride"};
  assert.equal((await upload(1)).status, 422);
  transcript = {...fields, distance: "5,125 km", date: "yesterday"};
  assert.deepEqual(await (await upload(1)).json(), {ok: true, changed: true});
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
  const publicState = await worker.fetch(new Request(origin + "/api/state"), env);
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
