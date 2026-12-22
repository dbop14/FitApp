// Points v2: Starting Weight comes only from the Participant's first Weigh-in.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { sign, startApp } = require('./helpers');
const { connectTestDb, resetTestDb, disconnectTestDb, daysFromToday, ymd } = require('./db');
const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const ChatMessage = require('../models/ChatMessage');
const FitnessHistory = require('../models/FitnessHistory');
const User = require('../models/User');
const { freezeDueResults } = require('../services/scoring/freezeResult');
const { recountV2Challenge } = require('../services/scoring/recountV2');
const { checkStartingWeights } = require('../scripts/checkStartingWeights');

let app;
before(async () => { await connectTestDb(); app = await startApp(); });
after(async () => { await app.close(); await disconnectTestDb(); });
beforeEach(async () => {
  await resetTestDb();
  await User.create({ googleId: 'u1', name: 'U', email: 'u1@example.com', weight: 210, dataSource: 'google-health' });
});

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const weekday = (offset) => DAYS[daysFromToday(offset).getDay()];

// Runs from 10 days ago; Weigh-in Days fall on offsets -8 and -1 unless told otherwise.
async function seed({ mode = 'v2', start = -10, weighInOffset = -1, participant = {}, ...extra } = {}) {
  const c = await Challenge.create({
    name: 'Weights', scoringMode: mode, stepGoal: 10000, weighInDay: weekday(weighInOffset), admin: 'u1',
    startDate: ymd(daysFromToday(start)), endDate: ymd(daysFromToday(20)), participants: ['u1@example.com'], ...extra,
  });
  if (participant) await ChallengeParticipant.create({ challengeId: c._id.toString(), userId: 'u1', startingWeight: null, ...participant });
  return c;
}
const stored = () => ChallengeParticipant.findOne({ userId: 'u1' }).lean();
const history = (offset, weight, source = 'google-health') => FitnessHistory.findOneAndUpdate(
  { userId: 'u1', date: daysFromToday(offset) }, { $set: { weight, source } }, { upsert: true });
async function call(method, path, body, user = 'u1') {
  const res = await fetch(app.base + path, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sign(user)}` }, body: body && JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}
const enter = async (c, offset, weight) => (await call('PUT', `/api/challenge/${c._id}/participant/u1/weight`, { weight, date: ymd(daysFromToday(offset)) })).json;

test('a weight entered on another day is saved but sets nothing, scores nothing and says so', async () => {
  const c = await seed({ matrixRoomId: '!room' });
  const res = await enter(c, -9, 205);
  assert.match(res.notCounted, /won't count in "Weights"\. Only weights recorded on the weigh-in day, \w+, count/);
  assert.equal((await FitnessHistory.findOne({ userId: 'u1' })).weight, 205);
  assert.equal((await stored()).startingWeight, null);
  assert.equal(await ChatMessage.countDocuments({ message: /weighed in/ }), 0);

  assert.equal((await enter(c, -8, 200)).notCounted, undefined);
  assert.equal((await enter(c, 0, 150)).participant.startingWeight, 200);
  const [{ result }] = await recountV2Challenge(c);
  assert.equal(result.categories.weightLoss, 0, 'the 150 from today does not score');
});

test('the first Weigh-in entered by hand sets Starting Weight, a correction updates it, later ones do not', async () => {
  const c = await seed();
  assert.equal((await enter(c, -8, 200)).participant.startingWeight, 200);
  assert.equal((await enter(c, -8, 202)).participant.startingWeight, 202);
  assert.equal((await enter(c, -1, 198)).participant.startingWeight, 202);
  assert.equal((await stored()).startingWeightDate, ymd(daysFromToday(-8)));
});

test('a synced Weigh-in sets Starting Weight on the next recount; other synced days do not', async () => {
  const c = await seed();
  await history(-15, 220); // the right weekday, but before the Challenge
  await history(-9, 210);
  await recountV2Challenge(c);
  assert.equal((await stored()).startingWeight, null);
  await history(-1, 196);
  await recountV2Challenge(c);
  assert.equal((await stored()).startingWeight, 196);
  await history(-8, 200); // arrives late, and is the real first Weigh-in
  await recountV2Challenge(c);
  assert.equal((await stored()).startingWeight, 200);
  await history(-8, null); // a sync that blanks the row doesn't move it to a later Weigh-in
  await recountV2Challenge(c);
  assert.equal((await stored()).startingWeight, 200);
});

test('weights before the start or after the end do not count', async () => {
  assert.match((await enter(await seed({ start: 7, weighInOffset: 0 }), 0, 200)).notCounted, /hasn't started/);
  assert.equal((await stored()).startingWeight, null);
  await ChallengeParticipant.deleteMany({});
  const over = await seed({ start: -20, weighInOffset: 0, endDate: ymd(daysFromToday(-3)) });
  assert.match((await enter(over, 0, 200)).notCounted, /is over/);
  assert.equal((await stored()).startingWeight, null);
});

test('a finished Challenge does not gain a Starting Weight once its result is official', async () => {
  const at = async (endOffset) => {
    await Challenge.deleteMany({});
    await ChallengeParticipant.deleteMany({});
    const c = await seed({ start: -20, weighInOffset: -8, endDate: ymd(daysFromToday(endOffset)) });
    await history(-8, 200);
    await recountV2Challenge(c);
    return (await stored()).startingWeight;
  };
  assert.equal(await at(-3), null);
  assert.equal(await at(-2), 200, 'still open for late data');
});

// Ended three days ago, so the result is due now. The last day is a Weigh-in Day.
const due = (participant) => seed({ start: -16, weighInOffset: -3, endDate: ymd(daysFromToday(-3)), autoFreeze: true, participant });

test('a first Weigh-in on the last day counts in the final count', async () => {
  const c = await due();
  await history(-4, 210); // not a Weigh-in
  await history(-3, 200);
  await freezeDueResults();
  const p = await stored();
  assert.deepEqual([p.startingWeight, p.startingWeightDate, p.finalWeight, p.weightLossPoints], [200, ymd(daysFromToday(-3)), 200, 0]);
  assert.ok((await Challenge.findById(c._id)).officialResultAt);
});

test('the final count finds a first Weigh-in no recount had seen, and scores from it', async () => {
  await due();
  await history(-10, 200);
  await history(-3, 196);
  await freezeDueResults();
  const p = await stored();
  assert.deepEqual([p.startingWeight, p.finalWeight, p.weightLossPoints, p.points], [200, 196, 30, 30]); // 1.5% counts in two weeks
});

test('after the freeze a Weigh-in changes neither Starting Weight nor its date, and the app says so', async () => {
  const c = await due();
  await history(-3, 200);
  await freezeDueResults();
  const frozen = await stored();
  const res = await enter(c, -10, 230); // an earlier Weigh-in, entered too late
  assert.match(res.notCounted, /scores are final/);
  assert.equal(res.participant.startingWeight, 200);
  await recountV2Challenge(await Challenge.findById(c._id));
  await checkStartingWeights({ apply: true, log: () => {} });
  const p = await stored();
  for (const f of ['startingWeight', 'startingWeightDate', 'finalWeight', 'points']) assert.equal(p[f], frozen[f], f);
  assert.equal((await FitnessHistory.findOne({ userId: 'u1', date: daysFromToday(-10) })).weight, 230, 'still saved');
});

test('an old Starting Weight is kept by the final count, and --apply leaves final scores alone', async () => {
  await due({ startingWeight: 210 });
  await history(-3, 200);
  await checkStartingWeights({ apply: true, log: () => {} }); // due, but not frozen yet
  await freezeDueResults();
  const found = await checkStartingWeights({ apply: true, log: () => {} });
  assert.deepEqual(found.map((f) => [f.stored, f.final]), [[210, true]]);
  assert.deepEqual([(await stored()).startingWeight, (await stored()).startingWeightDate], [210, undefined]);
});

test('switching the Scoring Mode before the start clears Starting Weight', async () => {
  const c = await seed({ mode: 'classic', start: 3, participant: { startingWeight: 210 } });
  assert.equal((await call('PUT', `/api/challenge/${c._id}`, { scoringMode: 'v2' })).status, 200);
  const p = await stored();
  assert.deepEqual([p.scoringMode, p.startingWeight], ['v2', undefined]);
});

test('repairing a missing participant record does not invent a Starting Weight', async () => {
  await seed({ participant: null });
  await history(-3, 210);
  await call('GET', '/api/user-challenges/u1');
  assert.equal((await stored()).startingWeight, null);
});

test('the admin tool cannot set a v2 Starting Weight', async () => {
  const c = await seed();
  const body = { userId: 'u1', challengeId: c._id.toString(), startingWeight: 250 };
  assert.equal((await call('POST', '/api/admin/update-starting-weight', body, 'admin-google-id')).status, 400);
  assert.equal((await stored()).startingWeight, null);
});

test('a Starting Weight stored before this rule is kept until the first Weigh-in is entered by hand', async () => {
  const c = await seed({ participant: { startingWeight: 210 } });
  await history(-8, 200);
  await history(-1, 198);
  await recountV2Challenge(c);
  await enter(c, -1, 197);
  assert.equal((await stored()).startingWeight, 210);
  await enter(c, -8, 201);
  assert.equal((await stored()).startingWeight, 201);
});

test('the check script lists old Starting Weights and only --apply changes them', async () => {
  const c = await seed({ participant: { startingWeight: 210 } });
  await history(-8, 200);
  const log = () => {};
  const found = await checkStartingWeights({ log });
  assert.deepEqual(found.map((f) => [f.stored, f.firstWeighIn.weight]), [[210, 200]]);
  assert.equal((await stored()).startingWeight, 210);
  await checkStartingWeights({ apply: true, log });
  assert.equal((await stored()).startingWeight, 200);
  assert.equal((await checkStartingWeights({ log })).length, 0);
  assert.ok(c);
});

test('Classic still takes Starting Weight from any day, with no warning', async () => {
  const c = await seed({ mode: 'classic' });
  const res = await enter(c, -9, 205);
  assert.equal(res.participant.startingWeight, 205);
  assert.equal('notCounted' in res, false);
});

test('--apply counts the last day when the process runs in UTC, as in the production container', async () => {
  const c = await seed({ participant: { startingWeight: 210 }, endDate: ymd(daysFromToday(0)) });
  await history(-8, 200);
  await FitnessHistory.create({ userId: 'u1', date: daysFromToday(0), steps: 10000, source: 'google-health' });
  const script = require('node:path').join(__dirname, '..', 'scripts', 'checkStartingWeights.js');
  const env = { ...process.env, TZ: 'UTC', MONGO_URI: process.env.MONGO_TEST_URI };
  await require('node:util').promisify(require('node:child_process').execFile)(process.execPath, [script, '--apply'], { env });
  const p = await stored();
  assert.equal(p.startingWeight, 200);
  assert.ok(p.stepPoints > 0, 'the steps from the last day score');
  assert.ok(c);
});

test('"has weighed in" appears in the chat of a Challenge with no Matrix room', async () => {
  const c = await seed();
  await enter(c, -8, 200);
  assert.equal(await ChatMessage.countDocuments({ challengeId: c._id.toString(), message: 'U has weighed in' }), 1);
});
