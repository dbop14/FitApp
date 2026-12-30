// Weight Goal: a Participant in a Points v2 Challenge chooses to lose or gain weight when
// joining. Classic only knows weight loss.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { sign, startApp } = require('./helpers');
const { connectTestDb, resetTestDb, disconnectTestDb, daysFromToday, ymd } = require('./db');
const V2 = require('../config/scoringV2');
const { scoreChallengeV2 } = require('../services/scoring/scoreChallengeV2');
const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const FitnessHistory = require('../models/FitnessHistory');
const User = require('../models/User');
const { freezeDueResults } = require('../services/scoring/freezeResult');

const weekday = (n) => daysFromToday(n).toLocaleDateString('en-US', { weekday: 'long' }).toLowerCase();
let app;
before(async () => { await connectTestDb(); app = await startApp(); });
after(async () => { await app.close(); await disconnectTestDb(); });
beforeEach(async () => {
  await resetTestDb();
  await User.create(['ann', 'bea'].map((u) => ({ googleId: u, name: u, email: `${u}@example.com` })));
});

const call = async (who, method, path, body) => {
  const res = await fetch(app.base + path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sign(who)}` }, body: body && JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
};
// A ten-day Challenge run by ann, ending `lastDay` days from today, with Weigh-in Days on its second and ninth day.
const seed = async (scoringMode, lastDay = 1) => {
  const c = await Challenge.create({
    name: 'C', scoringMode, startDate: ymd(daysFromToday(lastDay - 9)), endDate: ymd(daysFromToday(lastDay)), stepGoal: 10000,
    weighInDay: weekday(lastDay - 1), admin: 'ann', participants: ['ann@example.com'], challengeCode: 'CODE', autoFreeze: true,
  });
  await ChallengeParticipant.create({ challengeId: String(c._id), userId: 'ann' });
  return c;
};
const weigh = (userId, offset, weight) => FitnessHistory.create({ userId, date: daysFromToday(offset), weight, source: 'google-health' });
const join = (c, weightGoal) => call('bea', 'POST', `/api/leaderboard/${c._id}/participants`, { challengeCode: 'CODE', weightGoal });
const leave = (c) => call('bea', 'DELETE', `/api/leaderboard/${c._id}/participants/bea`);
const bea = (c) => ChallengeParticipant.findOne({ challengeId: String(c._id), userId: 'bea' }).lean();
const row = async (c) => (await call('ann', 'GET', `/api/leaderboard/${c._id}`)).json.find((r) => r.userId === 'bea');

test('gaining earns 20 points per 1%, counting 0.5% per week, and the rest waits', () => {
  const score = (weight, asOf, weightGoal = 'gain') => scoreChallengeV2([], [{ date: '2026-01-05', weight }], {
    ...V2, startDate: '2026-01-05', endDate: '2026-03-01', startingWeight: 150, weightGoal, asOf, timeZone: 'America/New_York',
  }).categories.weightLoss;
  assert.equal(score(150.3, '2026-01-06'), 4, '0.2%');
  assert.equal(score(153, '2026-01-11'), 10, '2% in week 1');
  assert.equal(score(153, '2026-01-12'), 20, 'week 2');
  assert.equal(score(153, '2026-03-01'), 40, 'all of it by week 4');
  assert.equal(score(147, '2026-03-01'), 0, 'losing earns nothing, and costs nothing');
  assert.equal(score(147, '2026-01-11', 'lose'), 15);
  assert.equal(score(147, '2026-01-11', null), 15, 'losing is the default');
  assert.equal(score(153, '2026-01-11', 'lose'), 0);
});

test('someone gaining scores on the leaderboard, and others see the goal and percentage but no weight', async () => {
  const c = await seed('v2');
  assert.equal((await join(c, 'gain')).status, 201);
  await weigh('bea', -7, 150);
  await weigh('bea', 0, 151.5); // 1% gained, day 9
  const r = await row(c);
  assert.deepEqual([r.weightGoal, r.weightLossPercentage, r.breakdown.weightLoss], ['gain', 1, 20]);
  assert.equal(r.startingWeight, undefined);
  assert.equal(r.lastWeight, undefined);
  assert.equal((await call('ann', 'GET', `/api/leaderboard/${c._id}`)).json.find((x) => x.userId === 'ann').weightGoal, 'lose');
});

test('the Official Result keeps the percentage gained', async () => {
  const c = await seed('v2', -3);
  await ChallengeParticipant.create({ challengeId: String(c._id), userId: 'bea', weightGoal: 'gain' });
  await weigh('bea', -11, 150);
  await weigh('bea', -4, 151.5);
  await freezeDueResults();
  const p = await bea(c);
  assert.deepEqual([p.weightLossPoints, p.weightLossPercentage], [20, 1]);
  const r = await row(c);
  assert.deepEqual([r.weightGoal, r.weightLossPercentage], ['gain', 1]);
  // Worked out again from the stored weights when the percentage was not saved.
  await ChallengeParticipant.updateOne({ _id: p._id }, { $unset: { weightLossPercentage: 1 } });
  assert.equal((await row(c)).weightLossPercentage, 1);
});

test('the goal is fixed on joining, also after leaving and rejoining', async () => {
  const c = await seed('v2');
  await join(c, 'gain');
  const p = await ChallengeParticipant.findOne({ challengeId: String(c._id), userId: 'bea' });
  p.weightGoal = 'lose';
  await p.save();
  assert.equal((await bea(c)).weightGoal, 'gain');
  assert.equal((await leave(c)).status, 200);
  const again = await join(c, 'lose');
  assert.equal(again.status, 201);
  assert.equal(again.json.participant.weightGoal, 'gain');
});

test('someone who never chose a goal loses weight, and can choose one by rejoining', async () => {
  const c = await seed('v2');
  await join(c);
  assert.equal((await bea(c)).weightGoal, undefined);
  assert.equal((await row(c)).weightGoal, 'lose');
  await leave(c);
  await join(c, 'gain');
  assert.equal((await bea(c)).weightGoal, 'gain');
});

test('Classic ignores the goal and still scores weight loss', async () => {
  const c = await seed('classic');
  await join(c, 'gain');
  assert.equal((await bea(c)).weightGoal, undefined);
  await ChallengeParticipant.updateOne({ userId: 'bea' }, { startingWeight: 150 });
  await weigh('bea', 0, 153);
  const r = await row(c);
  assert.deepEqual([r.weightGoal, r.weightLossPoints, r.weightLossPercentage], [undefined, 0, 0]);
});

test('the creator chooses a goal too, and an unknown goal is refused', async () => {
  const create = (body) => call('ann', 'POST', '/api/challenge', { name: 'N', startDate: ymd(daysFromToday(1)), endDate: ymd(daysFromToday(9)), stepGoal: 5000, ...body });
  const { json } = await create({ weightGoal: 'gain' });
  assert.equal((await ChallengeParticipant.findOne({ challengeId: json.challenge._id, userId: 'ann' })).weightGoal, 'gain');
  const before = await Challenge.countDocuments();
  assert.equal((await create({ weightGoal: 'maintain' })).status, 400);
  assert.equal(await Challenge.countDocuments(), before);
  const c = await seed('v2');
  assert.equal((await join(c, 'maintain')).status, 400);
  assert.equal(await bea(c), null);
});
