// Points History: the points of a Points v2 Challenge by day and type.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { sign, startApp } = require('./helpers');
const { connectTestDb, resetTestDb, disconnectTestDb, daysFromToday, ymd } = require('./db');
const V2 = require('../config/scoringV2');
const { scoreChallengeV2 } = require('../services/scoring/scoreChallengeV2');
const { dailyPoints } = require('../services/scoring/pointsHistory');
const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const FitnessHistory = require('../models/FitnessHistory');
const User = require('../models/User');
const { freezeDueResults } = require('../services/scoring/freezeResult');

const TYPES = ['steps', 'goalBonus', 'effort', 'strength', 'weekly', 'weightLoss'];
const weekday = (n) => daysFromToday(n).toLocaleDateString('en-US', { weekday: 'long' }).toLowerCase();
let app;
before(async () => { await connectTestDb(); app = await startApp(); });
after(async () => { await app.close(); await disconnectTestDb(); });
beforeEach(async () => {
  await resetTestDb();
  await User.create(['ann', 'bea', 'eve'].map((u) => ({ googleId: u, name: u, email: `${u}@example.com` })));
});

const get = async (who, path) => {
  const auth = who === 'BOT' ? { 'x-bot-secret': process.env.BOT_PASSWORD } : { Authorization: `Bearer ${sign(who)}` };
  const res = await fetch(app.base + path, { headers: auth });
  return { status: res.status, json: await res.json().catch(() => null) };
};
const history = (c, userId = 'ann', who = 'bea') => get(who, `/api/leaderboard/${c._id}/participants/${userId}/points-history`);
const board = async (c, userId = 'ann') => (await get('bea', `/api/leaderboard/${c._id}`)).json.find((r) => r.userId === userId);

// A ten-day Challenge between ann and bea, ending `lastDay` days from today. Its last day is a Weigh-in Day.
async function seed(lastDay, over = {}) {
  const c = await Challenge.create({
    name: 'C', scoringMode: 'v2', startDate: `${ymd(daysFromToday(lastDay - 9))}T08:00:00`, endDate: `${ymd(daysFromToday(lastDay))}T20:00:00`,
    stepGoal: 10000, weighInDay: weekday(lastDay), admin: 'ann', participants: [], challengeCode: 'CODE', autoFreeze: true, ...over,
  });
  for (const userId of ['ann', 'bea']) await ChallengeParticipant.create({ challengeId: String(c._id), userId });
  return c;
}
const log = (offset, data, userId = 'ann') => FitnessHistory.findOneAndUpdate(
  { userId, date: daysFromToday(offset) }, { $set: { source: 'google-health', ...data } }, { upsert: true });

const config = { ...V2, startDate: '2026-01-05', endDate: '2026-02-01', stepGoal: 10000, startingWeight: 200, asOf: '2026-01-31', timeZone: 'America/New_York' };
const jan = (d) => `2026-01-${String(d).padStart(2, '0')}`;
const split = (days, weighIns, over) => {
  const c = { ...config, ...over };
  const result = scoreChallengeV2(days, weighIns, c);
  return { result, daily: dailyPoints(result, weighIns, c), on: (d) => dailyPoints(result, weighIns, c).find((x) => x.date === jan(d)).points };
};
const assertAddsUp = ({ result, daily }) => {
  for (const t of TYPES) {
    assert.ok(Math.abs(daily.reduce((s, d) => s + d.points[t], 0) - result.categories[t]) < 1e-6, t);
  }
};

test('the weekly bonus is on the day the fifth active day is reached, once per block', () => {
  const active = [5, 6, 7, 9, 10, 11, 12, 13, 14, 15]; // block 1: 5-11, block 2: 12-18
  const s = split(active.map((d) => ({ date: jan(d), steps: 7000 })), []);
  assert.deepEqual(s.daily.filter((d) => d.points.weekly).map((d) => [d.date, d.points.weekly]), [[jan(10), 5]]);
  assertAddsUp(s);
});

test('Weight Points are the change of each day, down as well as up', () => {
  const s = split([], [{ date: jan(5), weight: 200 }, { date: jan(12), weight: 197 }, { date: jan(19), weight: 199 }]);
  assert.equal(s.on(5).weightLoss, 0);
  assert.equal(s.on(12).weightLoss, 30); // 1.5% lost, two weeks of 0.75%
  assert.equal(s.on(19).weightLoss, -20); // back to 0.5%
  assertAddsUp(s);
});

test('Weight Points also change without a Weigh-in when a new week raises the limit', () => {
  for (const [weightGoal, weight, perWeek] of [['lose', 190, 15], ['gain', 210, 10]]) {
    const s = split([], [{ date: jan(5), weight }], { weightGoal });
    assert.deepEqual([5, 6, 12, 19].map((d) => s.on(d).weightLoss), [perWeek, 0, perWeek, perWeek], weightGoal);
    assertAddsUp(s);
  }
});

test('the days add up to every total for any mix of data', () => {
  let x = 7;
  const random = (n) => { x = (x * 1103515245 + 12345) % 2147483648; return x % n; }; // same every run
  for (let run = 0; run < 200; run++) {
    const days = [];
    const weighIns = [];
    for (let d = 5; d <= 31; d++) {
      if (random(5)) days.push({ date: jan(d), steps: random(6) ? random(16000) : null, effortPoints: random(120), strengthSessions: random(3) });
      if (random(4) === 0) weighIns.push({ date: jan(d), weight: 185 + random(30) });
    }
    assertAddsUp(split(days, weighIns, { weightGoal: run % 2 ? 'gain' : 'lose', stepGoal: 8000 + random(5) * 1000, asOf: jan(10 + random(20)) }));
  }
});

test('a running Challenge: weeks, unfinished days, and the same totals as the leaderboard', async () => {
  const c = await seed(4); // started 5 days ago
  await log(-5, { steps: 12000, effortPoints: 30, strengthSessions: 1 });
  await log(-4, { steps: 0 });
  await log(-3, { steps: null, effortPoints: 30 }); // no steps
  await log(0, { steps: 4000 });
  const { status, json } = await history(c);
  assert.equal(status, 200);
  assert.equal(json.available, true);
  assert.deepEqual(json.weeks.map((w) => w.days.length), [7, 3]);
  assert.deepEqual(json.weeks.map((w) => w.future), [false, true]);
  const [first] = json.weeks;
  assert.deepEqual(first.days[0].points, { steps: 12, goalBonus: 2, effort: 3, strength: 4, weekly: 0, weightLoss: 0 });
  assert.equal(first.days[0].total, 21);
  assert.equal(first.days[0].provisional, false);
  assert.equal(first.days[2].noStepData, true);
  assert.equal(first.days[2].points.effort, 3);
  assert.deepEqual([first.days[5].date, first.days[5].provisional], [ymd(daysFromToday(0)), true]);
  assert.deepEqual(first.days[6], { date: ymd(daysFromToday(1)), future: true });
  const row = await board(c);
  assert.deepEqual(json.totals, row.breakdown);
  assert.equal(json.points, row.points);
  assert.equal(first.total, row.points);
  assert.equal(json.participant.rank, 1);
});

test('only Participants of the Challenge can see it, and it shows points only', async () => {
  const c = await seed(4);
  await log(-1, { steps: 12345, effortPoints: 47, moderateMinutes: 47, weight: 187.6 });
  assert.equal((await history(c, 'ann', 'ann')).status, 200);
  assert.equal((await history(c, 'ann', 'eve')).status, 403);
  assert.equal((await history(c, 'ann', 'BOT')).status, 403);
  assert.equal((await fetch(`${app.base}/api/leaderboard/${c._id}/participants/ann/points-history`)).status, 401);
  assert.equal((await history(c, 'eve')).status, 404);
  const { json } = await history(c);
  assert.doesNotMatch(JSON.stringify(json), /12345|187\.6|example\.com|"(startingWeight|lastWeight|effortPoints|moderateMinutes)"/);
  const keys = new Set(json.weeks.flatMap((w) => w.days).flatMap(Object.keys));
  assert.deepEqual([...keys].sort(), ['date', 'future', 'noStepData', 'points', 'provisional', 'total']);
});

test('Classic has none, and an Upcoming Challenge has only days to come', async () => {
  assert.equal((await history(await seed(4, { scoringMode: 'classic' }))).status, 404);
  const { json } = await history(await seed(12, { challengeCode: 'CODE2' }));
  assert.equal(json.available, true);
  assert.equal(json.points, 0);
  assert.ok(json.weeks.every((w) => w.future && w.days.every((d) => d.future)));
});

test('a finished Challenge: shown while it explains the final score, and never changes it', async () => {
  const c = await seed(-3);
  await log(-12, { steps: 12000 });
  await log(-10, { steps: 8000, weight: 200 });
  await log(-3, { steps: 12000, weight: 197 });
  await freezeDueResults();
  const stored = () => ChallengeParticipant.findOne({ userId: 'ann' }).lean();
  const final = await stored();
  assert.ok(final.weightLossPoints > 0);
  const before = (await history(c)).json;
  assert.equal(before.available, true);
  assert.equal(Math.round(before.weeks.reduce((s, w) => s + w.total, 0) * 100) / 100, final.points);
  assert.ok(before.weeks.every((w) => !w.provisional && w.days.every((d) => !d.provisional && !d.future)));

  await FitnessHistory.deleteOne({ userId: 'ann', date: daysFromToday(-12) });
  const { json } = await history(c);
  assert.equal(json.available, false);
  assert.deepEqual(json.weeks, []);
  assert.equal(json.points, final.points);
  assert.deepEqual(json.totals, before.totals);
  assert.deepEqual(await stored(), final);
});
