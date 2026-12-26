// Scores freeze at the Official Result, in both Scoring Modes.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { sign, startApp } = require('./helpers');
const { connectTestDb, resetTestDb, disconnectTestDb, daysFromToday, ymd } = require('./db');
const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const FitnessHistory = require('../models/FitnessHistory');
const User = require('../models/User');
const { recountV2Challenge } = require('../services/scoring/recountV2');
const { freezeDueResults } = require('../services/scoring/freezeResult');
const { officialAt } = require('../services/scoring/officialResult');
const v2Jobs = require('../services/scoring/v2Jobs');
const { recalcStepPointsForParticipant } = require('../scripts/backfillStepHistoryAndPoints');

const day = (n) => ymd(daysFromToday(n));
const weekday = (n) => daysFromToday(n).toLocaleDateString('en-US', { weekday: 'long' }).toLowerCase();
let app;
let internals;

before(async () => { await connectTestDb(); app = await startApp(); internals = require('../index.js').internals; });
after(async () => { await app.close(); await disconnectTestDb(); });
beforeEach(resetTestDb);

// A ten-day Challenge whose last day was `lastDay` days from today. Weigh-in Day is the last day.
async function seed(scoringMode, lastDay, { users = ['ann'], autoFreeze = true, ...over } = {}) {
  await User.create(users.map((u) => ({ googleId: u, name: u, email: `${u}@example.com` })));
  const c = await Challenge.create({
    name: 'C', scoringMode, startDate: `${day(lastDay - 9)}T08:00:00`, endDate: `${day(lastDay)}T20:00:00`, stepGoal: 10000,
    weighInDay: weekday(lastDay), admin: users[0], participants: [], challengeCode: 'CODE', autoFreeze, ...over,
  });
  for (const userId of users) await ChallengeParticipant.create({ challengeId: c._id.toString(), userId, startingWeight: 200 });
  return c;
}
const log = (userId, offset, data) => FitnessHistory.findOneAndUpdate(
  { userId, date: daysFromToday(offset) }, { $set: { source: 'google-health', ...data } }, { upsert: true });
const call = async (who, method, path, body) => {
  const auth = who === 'BOT' ? { 'x-bot-secret': process.env.BOT_PASSWORD } : { Authorization: `Bearer ${sign(who)}` };
  const res = await fetch(app.base + path, { method, headers: { 'Content-Type': 'application/json', ...auth }, body: body && JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
};
const standings = async (c, who = 'BOT') => (await call(who, 'GET', `/api/leaderboard/${c._id}/standings`)).json;
const SCORES = ['points', 'stepGoalPoints', 'stepGoalDaysAchieved', 'weightLossPoints', 'totalPoints', 'stepPoints', 'goalBonusPoints',
  'effortPoints', 'strengthPoints', 'weeklyPoints', 'startingWeight', 'finalWeight', 'weightLossPercentage'];
const scores = async (c, userId = 'ann') => {
  const p = await ChallengeParticipant.findOne({ challengeId: c._id.toString(), userId }).lean();
  return Object.fromEntries(SCORES.map((f) => [f, p[f]]));
};
// The first moment each mode is official, and the last day before that.
const MODES = [['classic', -1], ['v2', -3]];

for (const [mode, lastDay] of MODES) {
  test(`${mode}: the final count uses data up to the last day only, then the result is official`, async () => {
    const c = await seed(mode, lastDay);
    await log('ann', lastDay - 10, { steps: 12000 }); // before the start
    await log('ann', lastDay - 9, { steps: 12000 });
    await log('ann', lastDay, { steps: 12000, weight: 196 }); // 2% lost
    await log('ann', lastDay + 1, { steps: 12000, weight: 150 }); // after the end
    await freezeDueResults();
    const s = await scores(c);
    if (mode === 'classic') {
      assert.deepEqual([s.stepGoalPoints, s.weightLossPoints, s.points, s.finalWeight], [2, 2, 4, 196]);
    } else {
      // 2 x (12 steps + 2 goal bonus) + weight: 1.5% counts in two weeks, 20 points each
      assert.deepEqual([s.stepPoints, s.goalBonusPoints, s.weightLossPoints, s.points, s.totalPoints, s.finalWeight], [24, 4, 30, 58, 58, 196]);
    }
    const saved = await Challenge.findById(c._id);
    assert.equal(saved.officialResultAt.getTime(), officialAt(c).getTime());
  });

  test(`${mode}: nothing changes a score after the freeze`, async () => {
    const c = await seed(mode, lastDay);
    await log('ann', lastDay - 1, { steps: 12000 });
    await log('ann', lastDay, { steps: 9000, weight: 196 });
    await freezeDueResults();
    const frozen = await scores(c);
    const board = async () => (await call('ann', 'GET', `/api/leaderboard/${c._id}`)).json.map((r) => [r.points, r.weightLossPoints, r.lastWeight, r.rank]);
    const frozenBoard = await board();
    const unchanged = async (what) => {
      assert.deepEqual(await scores(c), frozen, what);
      assert.deepEqual(await board(), frozenBoard, `leaderboard after ${what}`);
      assert.deepEqual(await scores(c), frozen, `viewing the leaderboard after ${what}`);
    };
    await unchanged('the freeze');

    // A weight edited: on the last day, and today.
    for (const date of [day(lastDay), day(0)]) {
      assert.equal((await call('ann', 'PUT', `/api/challenge/${c._id}/participant/ann/weight`, { weight: 150, date })).status, 200);
      await unchanged(`a weight for ${date}`);
    }
    assert.equal((await FitnessHistory.findOne({ userId: 'ann', date: daysFromToday(0) })).weight, 150); // still recorded
    assert.equal((await ChallengeParticipant.findOne({ userId: 'ann' })).lastWeight, 150);

    // Steps synced late, through every route and job that scores.
    await log('ann', lastDay, { steps: 30000 });
    await log('ann', lastDay - 5, { steps: 30000 });
    await internals.recalculateStepPoints();
    await unchanged('the hourly job');
    await v2Jobs.finalizePass();
    await recountV2Challenge(await Challenge.findById(c._id));
    await unchanged('the Points v2 jobs');
    await recalcStepPointsForParticipant(await ChallengeParticipant.findOne({ userId: 'ann' }), c);
    await unchanged('the nightly backfill');
    const sync = { googleId: 'ann', name: 'ann', steps: 30000, weight: 150 };
    assert.equal((await call('ann', 'POST', '/api/save-user', sync)).status, 200);
    await unchanged('save-user');
    assert.equal((await call('ann', 'POST', '/api/user/userdata', sync)).status, 200);
    await unchanged('userdata');
    assert.equal((await call('ann', 'POST', '/api/sync-step-points', {})).status, 200);
    await unchanged('sync-step-points');
    assert.equal((await call('ann', 'POST', `/api/update-participant/${c._id}/ann`)).status, 200);
    await unchanged('update-participant');
  });

  test(`${mode}: a Participant with no data on the last day doesn't hold up the result`, async () => {
    const c = await seed(mode, lastDay, { users: ['ann', 'bea'] });
    await log('ann', lastDay - 1, { steps: 12000 });
    await log('bea', lastDay, { steps: 10000 });
    const s = await standings(c);
    assert.equal(s.official, true);
    assert.deepEqual(s.winners, mode === 'classic' ? ['ann', 'bea'] : ['ann']);
  });

  test(`${mode}: stored Weight-loss Points`, async () => {
    const c = await seed(mode, lastDay);
    await ChallengeParticipant.updateOne({ userId: 'ann' }, { weightLossPoints: 3, points: 3, lastWeight: 194 });
    await log('ann', lastDay + 1, { weight: 150 });
    await freezeDueResults();
    // Classic keeps them without a reading; Points v2 always counts from Weigh-ins.
    assert.equal((await scores(c)).weightLossPoints, mode === 'classic' ? 3 : 0);
  });

  test(`${mode}: a save that loaded the scores before the freeze can't bring them back`, async () => {
    const c = await seed(mode, lastDay);
    await log('ann', lastDay, { steps: 12000 });
    const stale = await ChallengeParticipant.findOne({ userId: 'ann' });
    await freezeDueResults();
    const frozen = await scores(c);
    assert.ok(frozen.points > 0);
    stale.points = 99;
    stale.weightLossPoints = 99;
    stale.lastStepCount = 5;
    await stale.save();
    assert.deepEqual(await scores(c), frozen);
    assert.equal((await ChallengeParticipant.findOne({ userId: 'ann' })).lastStepCount, 5);
  });

  test(`${mode}: opening the leaderboard freezes a result that is due, once`, async () => {
    const c = await seed(mode, lastDay);
    await log('ann', lastDay, { steps: 12000 });
    await Promise.all([1, 2, 3].map(() => call('ann', 'GET', `/api/leaderboard/${c._id}`)));
    const frozen = await scores(c);
    assert.ok(frozen.points > 0);
    assert.ok((await Challenge.findById(c._id)).officialResultAt);
    await log('ann', lastDay - 1, { steps: 12000 });
    await freezeDueResults();
    assert.deepEqual(await scores(c), frozen);
  });

  test(`${mode}: a Challenge that ended before freezing existed keeps its scores and gets no Official Result`, async () => {
    const c = await seed(mode, lastDay, { autoFreeze: false });
    await ChallengeParticipant.updateOne({ userId: 'ann' }, { points: 7, stepGoalPoints: 7, totalPoints: 7 });
    await log('ann', lastDay, { steps: 12000, weight: 190 });
    const before = await scores(c);
    await internals.recalculateStepPoints();
    assert.equal((await call('ann', 'GET', `/api/leaderboard/${c._id}`)).json[0].points, 7);
    const s = await standings(c);
    assert.equal(s.official, false);
    assert.deepEqual(s.winners, []);
    assert.deepEqual(await scores(c), before);
    assert.equal((await Challenge.findById(c._id)).officialResultAt, undefined);
  });
}

test('Points v2 scores stay open during the 48 hours, Classic scores do not', async () => {
  const v2 = await seed('v2', -2);
  await log('ann', -2, { steps: 12000 });
  await freezeDueResults();
  let s = await standings(v2);
  assert.deepEqual([s.official, s.winners, s.standings[0].points], [false, [], 14]);
  assert.equal(s.officialAt, officialAt(v2).toISOString());
  await log('ann', -3, { steps: 12000 });
  s = await standings(v2);
  assert.equal(s.standings[0].points, 28);

  const running = await Challenge.create({ name: 'Last day', startDate: day(-5), endDate: day(0), stepGoal: 10000 });
  await freezeDueResults();
  assert.equal((await Challenge.findById(running._id)).officialResultAt, undefined);
  assert.equal((await Challenge.findById(running._id)).autoFreeze, true); // marked, so it will freeze tonight
});

test('standings: ties share a rank, both win, and each mode has its own breakdown', async () => {
  const c = await seed('classic', -1, { users: ['ann', 'bea', 'cat'] });
  await log('ann', -1, { steps: 12000 });
  await log('bea', -2, { steps: 11000 });
  await User.updateOne({ googleId: 'ann' }, { picture: 'a.png' });
  const s = await standings(c);
  assert.deepEqual(s, {
    challengeId: c._id.toString(), challengeName: 'C', scoringMode: 'classic', official: true, officialAt: officialAt(c).toISOString(),
    winners: ['ann', 'bea'],
    standings: [
      { userId: 'ann', name: 'ann', picture: 'a.png', rank: 1, points: 1, weightLossPercentage: 0, breakdown: { steps: 1, weightLoss: 0 } },
      { userId: 'bea', name: 'bea', picture: null, rank: 1, points: 1, weightLossPercentage: 0, breakdown: { steps: 1, weightLoss: 0 } },
      { userId: 'cat', name: 'cat', picture: null, rank: 3, points: 0, weightLossPercentage: 0, breakdown: { steps: 0, weightLoss: 0 } },
    ],
  });
  await resetTestDb();
  const v2 = await seed('v2', -3, { users: ['ann', 'bea'] });
  for (const u of ['ann', 'bea']) await log(u, -3, { steps: 12000, effortPoints: 30 });
  const t = await standings(v2);
  assert.deepEqual(t.standings.map((r) => [r.rank, r.points]), [[1, 17], [1, 17]]);
  assert.deepEqual(t.standings[0].breakdown, { steps: 12, goalBonus: 2, effort: 3, strength: 0, weekly: 0, weightLoss: 0 });
  assert.deepEqual(t.winners, ['ann', 'bea']);
});

test('standings: nobody wins with 0 points', async () => {
  const s = await standings(await seed('classic', -1, { users: ['ann', 'bea'] }));
  assert.equal(s.official, true);
  assert.deepEqual(s.winners, []);
});

test('standings are for Participants and the bot only', async () => {
  const c = await seed('classic', -1);
  await User.create({ googleId: 'mallory', name: 'mallory' });
  assert.equal((await call('ann', 'GET', `/api/leaderboard/${c._id}/standings`)).status, 200);
  assert.equal((await call('mallory', 'GET', `/api/leaderboard/${c._id}/standings`)).status, 403);
  assert.equal((await fetch(`${app.base}/api/leaderboard/${c._id}/standings`)).status, 401);
});

test('a freeze that fails halfway is finished the next time', async () => {
  const c = await seed('classic', -1, { users: ['ann', 'bea'] });
  for (const u of ['ann', 'bea']) await log(u, -1, { steps: 12000 });
  const { save } = ChallengeParticipant.prototype;
  let saves = 0;
  ChallengeParticipant.prototype.save = function (...args) {
    if (++saves === 2) throw new Error('database down');
    return save.apply(this, args);
  };
  try { await freezeDueResults(); } finally { ChallengeParticipant.prototype.save = save; }
  assert.equal((await Challenge.findById(c._id)).officialResultAt, undefined);
  await freezeDueResults();
  assert.deepEqual((await standings(c)).winners, ['ann', 'bea']);
});

test("a Challenge's dates can't change after its last day", async () => {
  for (const mode of ['classic', 'v2']) { // Points v2 is not official yet, but it is over
    await resetTestDb();
    const c = await seed(mode, -1);
    for (const change of [{ endDate: day(5) }, { endDate: day(0) }, { startDate: day(3) }]) {
      const res = await call('ann', 'PUT', `/api/challenge/${c._id}`, change);
      assert.equal(res.status, 409, JSON.stringify(change));
    }
    assert.equal((await call('ann', 'PUT', `/api/challenge/${c._id}`, { name: 'Renamed' })).status, 200);
    const saved = (await call('ann', 'GET', `/api/challenge/${c._id}`)).json;
    assert.deepEqual([saved.name, saved.startDate, saved.endDate], ['Renamed', c.startDate, c.endDate]);
    assert.ok(saved.fixedFields.includes('endDate'));
  }
});

test('a new Challenge will freeze', async () => {
  await User.create({ googleId: 'ann', name: 'ann', email: 'ann@example.com' });
  const { json } = await call('ann', 'POST', '/api/challenge', { name: 'New', startDate: day(1), endDate: day(9), stepGoal: 5000 });
  assert.equal(json.challenge.autoFreeze, true);
});

for (const [mode, lastDay] of MODES) {
  test(`${mode}: nobody can leave once the result is due, so the Winner stays the Winner`, async () => {
    const c = await seed(mode, lastDay, { users: ['ann', 'win', 'bob'] });
    await log('win', lastDay, { steps: 20000 });
    await freezeDueResults();
    assert.equal((await call('win', 'DELETE', `/api/leaderboard/${c._id}/participants/win`)).status, 409);
    assert.deepEqual((await standings(c)).winners, ['win']);
  });

  test(`${mode}: nobody can join after the last day`, async () => {
    const c = await seed(mode, -1);
    await User.create({ googleId: 'late', name: 'late', email: 'late@example.com' });
    const res = await call('late', 'POST', `/api/leaderboard/${c._id}/participants`, { challengeCode: 'CODE' });
    assert.equal(res.status, 409);
    assert.equal(await ChallengeParticipant.countDocuments({ userId: 'late' }), 0);
  });
}

test('v2: leaving is still possible during the 48 hours', async () => {
  const c = await seed('v2', -1, { users: ['ann', 'bob'] });
  assert.equal((await call('bob', 'DELETE', `/api/leaderboard/${c._id}/participants/bob`)).status, 200);
});
