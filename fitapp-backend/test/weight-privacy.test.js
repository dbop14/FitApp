// Other Participants see a Weight-loss Percentage, never a weight (docs/adr/0004).
// ann runs the Challenge, bea is another Participant.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { sign, startApp } = require('./helpers');
const { connectTestDb, resetTestDb, disconnectTestDb, daysFromToday, ymd } = require('./db');
const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const FitnessHistory = require('../models/FitnessHistory');
const User = require('../models/User');
const { freezeDueResults } = require('../services/scoring/freezeResult');
const backfillWeightLossPercentage = require('../scripts/backfillWeightLossPercentage');

const weekday = (n) => daysFromToday(n).toLocaleDateString('en-US', { weekday: 'long' }).toLowerCase();
const BOT = 'BOT';
let app;
before(async () => { await connectTestDb(); app = await startApp(); });
after(async () => { await app.close(); await disconnectTestDb(); });
beforeEach(resetTestDb);

// A ten-day Challenge ending `lastDay` days from today, with two Weigh-in Days, the last one two days before the end.
async function seed(scoringMode, lastDay, { startingWeight = 200, ...over } = {}) {
  await User.create(['ann', 'bea'].map((u) => ({ googleId: u, name: u, email: `${u}@example.com`, weight: 211.3 })));
  const c = await Challenge.create({
    name: 'C', scoringMode, startDate: ymd(daysFromToday(lastDay - 9)), endDate: ymd(daysFromToday(lastDay)), stepGoal: 10000,
    weighInDay: weekday(lastDay - 2), admin: 'ann', participants: ['ann@example.com', 'bea@example.com'], challengeCode: 'CODE', autoFreeze: true, ...over,
  });
  for (const userId of ['ann', 'bea']) await ChallengeParticipant.create({ challengeId: c._id.toString(), userId, startingWeight, lastWeight: startingWeight });
  return c;
}
const log = (userId, offset, data) => FitnessHistory.findOneAndUpdate(
  { userId, date: daysFromToday(offset) }, { $set: { source: 'google-health', ...data } }, { upsert: true });
const call = async (who, method, path, body) => {
  const auth = who === BOT ? { 'x-bot-secret': process.env.BOT_PASSWORD } : { Authorization: `Bearer ${sign(who)}` };
  const res = await fetch(app.base + path, { method, headers: { 'Content-Type': 'application/json', ...auth }, body: body && JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
};
const get = async (who, path) => {
  const { status, json } = await call(who, 'GET', path);
  assert.equal(status, 200, path);
  return json;
};
const board = (c, who = 'ann') => get(who, `/api/leaderboard/${c._id}`);
const details = async (c, userId, who = 'ann') => (await get(who, `/api/challenge/${c._id}/participant/${userId}`)).participant;
const of = (rows, userId) => rows.find((r) => r.userId === userId);

// Every weight field at any depth. Points and percentages are fine.
const ALLOWED = ['weightLoss', 'weightLossPoints', 'weightLossPercentage', 'weightGoal'];
function weightFields(value, path = '') {
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([k, v]) => [
    ...(/weight/i.test(k) && !ALLOWED.includes(k) ? [`${path}.${k}`] : []), ...weightFields(v, `${path}.${k}`)]);
}

// Before and after the Official Result, in both Scoring Modes.
const CASES = [
  ['classic', 2, 'running'], ['classic', -1, 'official'],
  ['v2', 2, 'running'], ['v2', -1, 'over, not official yet'], ['v2', -3, 'official'],
];
for (const [mode, lastDay, when] of CASES) {
  test(`${mode}, ${when}: others get the percentage and no weights, you get your own weights`, async () => {
    const c = await seed(mode, lastDay);
    for (const u of ['ann', 'bea']) await log(u, lastDay - 2, { steps: 12000, weight: 193.8 }); // 3.1% lost

    for (const [me, other] of [['ann', 'bea'], ['bea', 'ann']]) { // ann is the Challenge Admin
      const rows = await board(c, me);
      assert.deepEqual(weightFields(of(rows, other)), []);
      assert.deepEqual([of(rows, me).startingWeight, of(rows, me).lastWeight], [200, 193.8]);
      assert.deepEqual(rows.map((r) => r.weightLossPercentage), [3.1, 3.1]);

      const theirs = await details(c, other, me);
      assert.deepEqual(weightFields(theirs), []);
      const mine = await details(c, me, me);
      assert.equal(mine.startingWeight, 200);
      assert.ok(mine.lastWeight > 0);
      for (const d of [theirs, mine]) {
        const row = of(rows, d.userId);
        assert.deepEqual([d.weightLossPercentage, d.weightLossPoints, d.points], [3.1, row.weightLossPoints, row.points]);
      }
    }
    assert.deepEqual(weightFields(await board(c, BOT)), []);
    for (const who of ['ann', BOT]) {
      const { standings } = await get(who, `/api/leaderboard/${c._id}/standings`);
      assert.deepEqual(weightFields(standings), []);
      assert.deepEqual(standings.map((r) => r.weightLossPercentage), [3.1, 3.1]);
    }
  });
}

test('Challenge objects and joining carry no weights of others', async () => {
  const c = await seed('v2', 2);
  await User.create({ googleId: 'cat', name: 'cat', email: 'cat@example.com', weight: 150 });
  const joined = await call('cat', 'POST', `/api/leaderboard/${c._id}/participants`, { challengeCode: 'CODE' });
  assert.equal(joined.status, 201);
  assert.deepEqual(weightFields(joined.json), []);
  assert.deepEqual(weightFields(await get('ann', `/api/challenge/${c._id}`)), []);
  assert.deepEqual(weightFields(await get('ann', '/api/user-challenges/ann')), []);
});

test("the bot's service account gets no weights from the User routes, the User does", async () => {
  await seed('v2', 2);
  await User.updateOne({ googleId: 'ann' }, { dataSource: 'none' });
  await log('ann', -1, { weight: 193.8 });
  for (const path of ['/api/user/userdata?googleId=ann', '/api/user/latest-weight/ann', '/api/user/fitness-history/ann']) {
    assert.deepEqual(weightFields(await get(BOT, path)), [], path);
    assert.notDeepEqual(weightFields(await get('ann', path)), [], path);
  }
  const saved = await call(BOT, 'POST', '/api/user/userdata', { googleId: 'bea', name: 'bea', weight: 190 });
  assert.equal(saved.status, 200);
  assert.deepEqual(weightFields(saved.json), []);
});

test('an App Admin gets nobody\'s weights from the maintenance routes', async () => {
  const c = await seed('classic', 2);
  await log('bea', -1, { weight: 193.8, weightSource: 'manual' });
  await ChallengeParticipant.updateOne({ userId: 'bea' }, { lastWeight: 193.8 });
  const day = (n) => ymd(daysFromToday(n));
  const admin = async (method, path, body) => {
    const { status, json } = await call('admin-google-id', method, path, body);
    assert.equal(status, 200, path);
    assert.deepEqual(weightFields(json), [], path);
    assert.doesNotMatch(JSON.stringify(json), /193\.8|211\.3|197\.7|188\.6/, path);
    return json;
  };
  const { user, participations } = await admin('GET', '/api/debug/user/bea');
  assert.deepEqual([user.name, participations.length], ['bea', 1]);
  const { participant } = await admin('POST', '/api/admin/update-starting-weight', { userId: 'bea', challengeId: String(c._id), startingWeight: 197.7 });
  assert.equal(participant.weightLossPoints, 2);
  await admin('POST', '/api/admin/fix-weight-date', { userId: 'bea', oldDate: day(-1), newDate: day(-2) });
  await admin('POST', '/api/admin/add-historical-weight', { userId: 'bea', weight: 188.6, date: `${day(-1)}T12:00:00` });
  const p = await ChallengeParticipant.findOne({ userId: 'bea' });
  assert.deepEqual([p.startingWeight, p.lastWeight], [197.7, 188.6]);
  assert.equal((await FitnessHistory.findOne({ userId: 'bea', date: daysFromToday(-2) })).weight, 193.8);
});

for (const mode of ['classic', 'v2']) {
  test(`${mode}: weight gain shows as 0`, async () => {
    const c = await seed(mode, 2);
    await log('bea', 0, { weight: 210 });
    assert.equal(of(await board(c), 'bea').weightLossPercentage, 0);
  });

  test(`${mode}: no Starting Weight means no percentage, before and after the Official Result`, async () => {
    const c = await seed(mode, 2, { startingWeight: null });
    assert.equal(of(await board(c), 'bea').weightLossPercentage, null);
    await resetTestDb();
    const over = await seed(mode, mode === 'v2' ? -3 : -1, { startingWeight: null });
    assert.equal(of(await board(over), 'bea').weightLossPercentage, null);
  });

  test(`${mode}: the saved percentage stays after the Official Result, without any stored weight`, async () => {
    const lastDay = mode === 'v2' ? -3 : -1;
    const c = await seed(mode, lastDay);
    await log('bea', lastDay - 2, { weight: 193.8 });
    await freezeDueResults();
    const [before] = await board(c);
    assert.equal(before.weightLossPercentage, 3.1);
    await log('bea', 0, { weight: 150 });
    await call('bea', 'POST', `/api/update-participant/${c._id}/bea`);
    const p = await ChallengeParticipant.findOne({ userId: 'bea' });
    p.weightLossPercentage = 25;
    await p.save(); // ignored, like any other score
    await ChallengeParticipant.updateMany({}, { $unset: { startingWeight: 1, lastWeight: 1, finalWeight: 1 } });
    await FitnessHistory.deleteMany({});
    const [row] = await board(c);
    assert.deepEqual([row.userId, row.weightLossPercentage, row.points, row.rank], ['bea', 3.1, before.points, 1]);
    assert.equal((await details(c, 'bea')).weightLossPercentage, 3.1);
  });
}

test('Points v2 shows the real percentage, not the capped one its points count', async () => {
  const c = await seed('v2', 6); // day 4: at most 0.75% counts
  await log('bea', 4 - 7, { weight: 180 });
  const bea = of(await board(c), 'bea');
  assert.deepEqual([bea.weightLossPercentage, bea.weightLossPoints], [10, 15]);
});

test('Points v2: a weight that is not a Weigh-in gives no percentage', async () => {
  const c = await seed('v2', -3);
  await ChallengeParticipant.updateMany({}, { lastWeight: 180 });
  await freezeDueResults();
  assert.equal(of(await board(c), 'bea').weightLossPercentage, null);
  // Also for a result frozen before percentages were saved.
  await ChallengeParticipant.updateMany({}, { $unset: { weightLossPercentage: 1 } });
  assert.equal(of(await board(c), 'bea').weightLossPercentage, null);
});

test('the one-time script fills in Official Results only, and is safe to run twice', async () => {
  const v2 = await seed('v2', -3);
  await log('bea', -5, { weight: 193.8 });
  await User.deleteMany({});
  const classic = await seed('classic', -1);
  await User.deleteMany({});
  const running = await seed('classic', 2);
  await freezeDueResults();
  await ChallengeParticipant.updateMany({}, { $unset: { weightLossPercentage: 1 } }); // as if frozen by the old code
  const all = () => ChallengeParticipant.find({}).sort({ _id: 1 }).lean();
  const old = await all();
  const lines = [];
  const run = (apply) => backfillWeightLossPercentage({ apply, log: (l) => lines.push(l) });

  assert.deepEqual(await run(false), { missing: 4, saved: 0 });
  assert.deepEqual(await all(), old);
  const fallback = (await board(v2)).map((r) => r.weightLossPercentage);

  assert.deepEqual(await run(true), { missing: 4, saved: 4 });
  const filled = await all();
  assert.deepEqual(filled.map(({ weightLossPercentage, ...rest }) => rest), old); // points and weights untouched
  const pct = (c, userId) => filled.find((p) => p.challengeId === c._id.toString() && p.userId === userId).weightLossPercentage;
  assert.equal(pct(v2, 'bea'), 3.1);
  assert.equal(pct(v2, 'ann'), 0);
  assert.equal(pct(classic, 'bea'), 3.1);
  assert.equal(pct(running, 'bea'), undefined);
  assert.deepEqual((await board(v2)).map((r) => r.weightLossPercentage), fallback);

  assert.deepEqual(await run(true), { missing: 0, saved: 0 });
  assert.deepEqual(await all(), filled);
  assert.doesNotMatch(lines.join('\n'), /193\.8|200/);
});
