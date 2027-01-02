// Oura workouts (#50): Effort from heart rate only, and strength sessions. All data is made up.
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
require('./helpers'); // sets the token key
const { connectTestDb, resetTestDb, disconnectTestDb } = require('./db');
const { fakeOura, restoreFetch, json } = require('./fakeOura');
const User = require('../models/User');
const FitnessHistory = require('../models/FitnessHistory');
const health = require('../services/health');

let oura;
before(connectTestDb);
after(async () => {
  restoreFetch();
  await disconnectTestDb();
});
beforeEach(async () => {
  await resetTestDb();
  process.env.OURA_ENABLED = 'true';
  oura = fakeOura();
});
afterEach(() => assert.deepEqual(oura.problems, []));

const DAY = '2026-11-10';
const user = (fields) => User.create({
  googleId: 'u1', dataSource: 'oura', ouraAccessToken: 'ou-access', ouraRefreshToken: 'ou-refresh', ouraTokenExpiry: Date.now() + 3600e3, ...fields,
});

// A workout of `minutes` from a New York time (-05:00 in November).
function workout(minutes, { activity = 'cycling', source = 'confirmed', intensity = 'moderate', from = `${DAY}T12:00:00` } = {}) {
  const start = Date.parse(`${from}-05:00`);
  const local = (t) => `${new Date(t - 5 * 3600e3).toISOString().slice(0, 19)}-05:00`;
  oura.workouts.push({ activity, source, intensity, start_datetime: local(start), end_datetime: local(start + minutes * 60e3) });
  return {
    // A sample every 10 seconds from minute `a` to minute `b`.
    heartRate(bpm, a = 0, b = minutes) {
      for (let t = start + a * 60e3; t < start + b * 60e3; t += 10e3) oura.heartRate.push({ timestamp: new Date(t).toISOString(), bpm, source: 'workout' });
      return this;
    },
  };
}

const sync = async (u, options) => health.syncHealthHistory(u, { days: 2, now: new Date(`${DAY}T23:00:00Z`), ...options });
async function day(ymd = DAY) {
  const rows = await FitnessHistory.find({ userId: 'u1' }).lean();
  const row = rows.find((r) => r.date.getTime() === new Date(`${ymd}T00:00:00`).getTime());
  return row && [row.effortPoints, row.moderateMinutes, row.vigorousMinutes, row.strengthSessions];
}

test('Effort counts moderate minutes once and vigorous minutes twice, from heart rate', async () => {
  // Default max 185: moderate from 118.4 bpm, vigorous from 142.45.
  workout(40).heartRate(100, 0, 10).heartRate(125, 10, 30).heartRate(150, 30, 40);
  await sync(await user());
  assert.deepEqual(await day(), [40, 20, 10, 0]);
  assert.equal((await FitnessHistory.findOne({ effortPoints: 40 })).activitySource, 'oura');
});

test('Effort uses the User\'s own max heart rate', async () => {
  workout(20).heartRate(125);
  await sync(await user({ maxHeartRate: 160 })); // vigorous from 123.2
  assert.deepEqual(await day(), [40, 0, 20, 0]);
});

test('time without heart rate earns nothing, whatever Oura\'s label says', async () => {
  workout(60, { intensity: 'hard' });
  workout(30, { intensity: 'hard', from: `${DAY}T15:00:00` }).heartRate(125, 0, 10); // then the signal is lost
  await sync(await user());
  assert.deepEqual(await day(), [11, 11, 0, 0]); // the last sample holds for 60 seconds at most
});

test('gaps of up to 5 minutes count when the heart rate is up on both sides, at the lower zone', async () => {
  // One sample at each [minute, bpm] of a 30-minute workout -> [Effort, moderate, vigorous]
  const cases = {
    'both moderate': [[[0, 125], [5, 125]], [6, 6, 0]], // 5 bridged + 1 after the last sample
    'both vigorous': [[[0, 150], [5, 150]], [12, 0, 6]],
    'one of each': [[[0, 150], [5, 125]], [7, 5, 1]],
    'easy afterwards': [[[0, 125], [5, 100]], [1, 1, 0]],
    'easy before': [[[0, 100], [5, 125]], [1, 1, 0]],
    'longer than 5 minutes': [[[0, 125], [6, 125]], [2, 2, 0]],
  };
  const u = await user();
  for (const [name, [samples, expected]] of Object.entries(cases)) {
    oura.workouts.length = 0;
    oura.heartRate.length = 0;
    const w = workout(30);
    for (const [minute, bpm] of samples) w.heartRate(bpm, minute, minute + 1 / 6);
    await sync(u);
    assert.deepEqual((await day()).slice(0, 3), expected, name);
  }
});

test('strength of 20 minutes or more counts without heart rate, unless entered by hand', async () => {
  const strength = (minutes, source, ymd) => workout(minutes, { activity: 'strengthTraining', source, from: `${ymd}T12:00:00` });
  strength(20, 'confirmed', '2026-11-08');
  strength(19, 'confirmed', '2026-11-09');
  strength(45, 'manual', '2026-11-09');
  workout(45, { activity: 'crossFit', source: 'autodetected' }); // WHOOP's list has `crossfit`
  await sync(await user(), { days: 3 });
  assert.deepEqual([await day('2026-11-08'), await day('2026-11-09'), await day()], [[0, 0, 0, 1], [0, 0, 0, 0], [0, 0, 0, 1]]);
});

test('housework and WHOOP\'s excluded activities earn no Effort, and their heart rate isn\'t read', async () => {
  for (const [i, activity] of ['houseWork', 'meditation', 'sauna', 'iceBath'].entries()) {
    workout(30, { activity, from: `${DAY}T1${i}:00:00` }).heartRate(150);
  }
  await sync(await user());
  assert.deepEqual(await day(), [0, 0, 0, 0]);
  assert.equal(oura.of('heartrate').length, 0);
});

test('a workout under 10 minutes earns no Effort', async () => {
  workout(9).heartRate(150);
  await sync(await user());
  assert.equal((await day())[0], 0);
});

test('a workout counts on the calendar day it starts, also between midnight and 4am', async () => {
  workout(20, { from: '2026-11-09T01:30:00' }).heartRate(125); // Oura files it under Nov 8
  workout(20, { from: '2026-11-09T23:50:00' }).heartRate(150); // ends on Nov 10
  workout(20, { from: '2026-11-08T12:00:00' }).heartRate(125); // before the synced days
  await sync(await user());
  assert.deepEqual([await day('2026-11-08'), await day('2026-11-09'), await day()], [undefined, [60, 20, 20, 0], [0, 0, 0, 0]]);
});

test('no heart-rate reading or workout detail is stored', async () => {
  workout(20).heartRate(127);
  await sync(await user());
  const db = JSON.stringify([await User.collection.find().toArray(), await FitnessHistory.collection.find().toArray()]);
  for (const text of ['127', 'cycling', 'bpm', 'confirmed']) assert.ok(!db.includes(text), text);
});

test('when Oura fails to give workouts or heart rate, the Effort already stored stays and the rest still syncs', async () => {
  workout(20).heartRate(125);
  oura.days = { [DAY]: 5000 };
  const u = await user();
  await sync(u);
  for (const [read, steps] of [['heartrate', 6000], ['workout', 7000]]) {
    oura.days = { [DAY]: steps };
    oura.answers = { [read]: () => json(500, {}) };
    await sync(u);
    assert.deepEqual(await day(), [20, 20, 0, 0], read);
    assert.equal((await FitnessHistory.findOne({ effortPoints: 20 })).steps, steps, read);
  }
});

test('Oura refusing workouts is remembered until a sync gets everything', async () => {
  const u = await user();
  const lastError = async () => (await User.findOne({ googleId: 'u1' })).ouraLastError;
  oura.answers = { workout: () => json(403, { detail: 'Missing scopes: workout' }) };
  await sync(u);
  assert.equal(await lastError(), 'permission');
  oura.answers = { workout: () => json(500, {}) };
  await sync(u);
  assert.equal(await lastError(), 'permission', 'an outage says nothing about the permission');
  oura.answers = {};
  await sync(u);
  assert.equal(await lastError(), undefined);
});
