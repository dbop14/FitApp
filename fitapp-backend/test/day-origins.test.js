// Where a day's steps and activity came from, and separately its weight (#44).
process.env.FITBIT_CLIENT_ID = 'test-client';
process.env.FITBIT_CLIENT_SECRET = 'test-secret';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { sign, startApp } = require('./helpers');
const { connectTestDb, resetTestDb, disconnectTestDb, daysFromToday, ymd } = require('./db');
const User = require('../models/User');
const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const FitnessHistory = require('../models/FitnessHistory');
const { writeRows } = require('../services/health');
const { syncFitbitHistory } = require('../services/fitbitService');
const { syncGoogleFitHistoryForUser } = require('../scripts/backfillStepHistoryAndPoints');
const { dayOrigins } = require('../services/health/dayOrigins');
const { scoreParticipant, finalizeV2Days } = require('../services/scoring/recountV2');
const recordDayOrigins = require('../scripts/recordDayOrigins');

let app;
const realFetch = global.fetch;
before(async () => {
  await connectTestDb();
  app = await startApp();
});
after(async () => {
  global.fetch = realFetch;
  await app.close();
  await disconnectTestDb();
});
beforeEach(async () => {
  await resetTestDb();
  global.fetch = realFetch;
});

const call = async (method, path, body, userId = 'u1') => {
  const res = await fetch(app.base + path, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sign(userId)}` },
    ...(body && { body: JSON.stringify(body) }),
  });
  assert.equal(res.status, 200, `${method} ${path}`);
  return res.json();
};
const json = (body) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

async function join({ mode = 'v2', daysAgo = 7, startingWeight = 200 } = {}) {
  const c = await Challenge.create({
    name: 'c', scoringMode: mode, stepGoal: 10000, participants: ['u1'], admin: 'u1',
    startDate: ymd(daysFromToday(-daysAgo)), endDate: ymd(daysFromToday(21)),
  });
  await ChallengeParticipant.create({ challengeId: String(c._id), userId: 'u1', startingWeight });
  return c;
}
const user = (fields) => User.create({ googleId: 'u1', name: 'A', email: 'a@example.com', ...fields });
const seed = (offset, fields) => FitnessHistory.create({ userId: 'u1', date: daysFromToday(offset), ...fields });
const day = (offset = 0) => FitnessHistory.findOne({ userId: 'u1', date: daysFromToday(offset) }).lean();
const typeWeight = (c, weight, offset = 0) => call('PUT', `/api/challenge/${c._id}/participant/u1/weight`, { weight, date: ymd(daysFromToday(offset)) });
const upload = (body) => call('POST', '/api/user/userdata', { googleId: 'u1', name: 'A', ...body });
const sync = (offset, row, source) => writeRows('u1', [{ date: ymd(daysFromToday(offset)), ...row }], source);
const stored = ({ steps, weight, stepsSource, weightSource }) => ({ steps, weight, stepsSource, weightSource });

// Google Fit reports these days: { offset: { steps, kg } }.
function mockGoogleFit(days) {
  global.fetch = async (url, opts) => {
    if (!String(url).includes('googleapis.com')) return realFetch(url, opts);
    if (!String(url).includes('dataset:aggregate')) return new Response('{}', { status: 404 });
    return json({
      bucket: Object.entries(days).map(([offset, d]) => ({
        startTimeMillis: daysFromToday(Number(offset)).getTime(),
        dataset: [
          { dataTypeName: 'com.google.step_count.delta', point: d.steps ? [{ value: [{ intVal: d.steps }] }] : [] },
          { dataTypeName: 'com.google.weight', point: d.kg ? [{ value: [{ fpVal: d.kg }] }] : [] },
        ],
      })),
    });
  };
}
const googleFitUser = () => user({ dataSource: 'google-fit', accessToken: 'a', refreshToken: 'r', tokenExpiry: Date.now() + 5 * 86400e3 });

// --- both origins, in either order --------------------------------------------------

test('a weight typed after the sync leaves the origin of the steps alone', async () => {
  await user({ dataSource: 'whoop' });
  const c = await join();
  await sync(0, { steps: 9000, weight: 190 }, 'whoop');
  await typeWeight(c, 188);
  assert.deepEqual(stored(await day()), { steps: 9000, weight: 188, stepsSource: 'whoop', weightSource: 'manual' });
});

test('a weight typed before the sync stays, and the steps get their own origin', async () => {
  await user({ dataSource: 'whoop' });
  const c = await join();
  await typeWeight(c, 188);
  assert.equal((await day()).stepsSource, undefined, 'no steps yet, so no origin');
  await sync(0, { steps: 9000, weight: 190 }, 'whoop');
  assert.deepEqual(stored(await day()), { steps: 9000, weight: 188, stepsSource: 'whoop', weightSource: 'manual' });
});

test('steps and weight can come from two Data Sources', async () => {
  await sync(-1, { steps: 7000, weight: 190 }, 'google-health');
  await sync(-1, { weight: 191 }, 'whoop');
  assert.deepEqual(stored(await day(-1)), { steps: 7000, weight: 191, stepsSource: 'google-health', weightSource: 'whoop' });
});

test('writing to a day stored before this change keeps what its old label says', async () => {
  await user({ dataSource: 'whoop' });
  const c = await join();
  await seed(0, { steps: 9000, source: 'whoop' });
  await typeWeight(c, 188);
  assert.deepEqual(dayOrigins(await day()), { stepsSource: 'whoop', activitySource: null, weightSource: 'manual' });

  await seed(-1, { steps: 0, weight: 188, source: 'manual' });
  await sync(-1, { steps: 5000, weight: 190 }, 'whoop');
  assert.equal((await day(-1)).weight, 188);
  assert.deepEqual(dayOrigins(await day(-1)), { stepsSource: 'whoop', activitySource: null, weightSource: 'manual' });
});

test('a Finalized Day keeps the origin of its locked steps', async () => {
  await seed(-5, { steps: 8000, source: 'google-fit', finalized: true });
  await seed(-6, { steps: 8000, stepsSource: 'google-fit', finalized: true });
  for (const offset of [-5, -6]) {
    await sync(offset, { steps: 12000, weight: 190 }, 'whoop');
    const row = await day(offset);
    assert.equal(row.steps, 8000);
    assert.deepEqual(dayOrigins(row), { stepsSource: 'google-fit', activitySource: null, weightSource: 'whoop' });
  }
  const doc = await FitnessHistory.findOne({ userId: 'u1', date: daysFromToday(-6) });
  doc.stepsSource = 'whoop';
  await doc.save();
  assert.equal((await day(-6)).stepsSource, 'google-fit');
});

// --- browser uploads ------------------------------------------------------------------

for (const [path, send] of [
  ['userdata', (body) => upload(body)],
  ['save-user', (body) => call('POST', '/api/save-user', { googleId: 'u1', name: 'A', ...body })],
]) {
  test(`${path}: an upload comes from Google Fit`, async () => {
    await user({ dataSource: 'google-fit' });
    await send({ steps: 6000, weight: 190 });
    assert.deepEqual(stored(await day()), { steps: 6000, weight: 190, stepsSource: 'google-fit', weightSource: 'google-fit' });
  });

  test(`${path}: an upload never replaces a weight typed that day`, async () => {
    await user({ dataSource: 'google-fit' });
    const c = await join({ mode: 'classic' });
    await typeWeight(c, 188);
    for (const weight of [188, 195, null]) {
      await send({ steps: 6000, weight });
      assert.deepEqual(stored(await day()), { steps: 6000, weight: 188, stepsSource: 'google-fit', weightSource: 'manual' });
      assert.equal((await User.findOne({ googleId: 'u1' })).weight, 188);
      assert.equal((await ChallengeParticipant.findOne({ userId: 'u1' })).lastWeight, 188);
    }
  });

  test(`${path}: a weight that is already stored for that day keeps its origin`, async () => {
    await user({ dataSource: 'google-fit' });
    await seed(0, { steps: 100, weight: 190, source: 'sync' });
    await send({ steps: 6000, weight: 190 });
    assert.deepEqual(dayOrigins(await day()), { stepsSource: 'google-fit', activitySource: null, weightSource: 'unknown' });
  });

  test(`${path}: a stored weight sent back on a later day isn't Google Fit's`, async () => {
    await user({ dataSource: 'google-fit' });
    await seed(-2, { weight: 188, weightSource: 'manual' });
    await send({ steps: 6000, weight: 188 });
    assert.equal((await day()).weightSource, 'unknown', 'typed on another day, so not typed today');
    await send({ steps: 6000, weight: 187 });
    assert.deepEqual(stored(await day()), { steps: 6000, weight: 187, stepsSource: 'google-fit', weightSource: 'google-fit' });
  });
}

test('an upload for a past day keeps the stored steps, their origin and a typed weight', async () => {
  await user({ dataSource: 'google-fit' });
  const c = await join({ mode: 'classic' });
  await typeWeight(c, 185);
  await seed(-3, { steps: 9000, weight: 188, stepsSource: 'fitbit', weightSource: 'manual' });
  await upload({ steps: 12000, weight: 195, date: daysFromToday(-3).toISOString() });
  assert.deepEqual(stored(await day(-3)), { steps: 9000, weight: 188, stepsSource: 'fitbit', weightSource: 'manual' });
  assert.equal((await ChallengeParticipant.findOne({ userId: 'u1' })).lastWeight, 185);
});

// --- Legacy Sources -------------------------------------------------------------------

test('Google Fit syncs keep a typed weight and record their own steps', async () => {
  await googleFitUser();
  const c = await join({ mode: 'classic' });
  await typeWeight(c, 188);
  await seed(-1, { steps: 0, weight: 189, source: 'manual' });
  mockGoogleFit({ '-1': { steps: 7000, kg: 90 }, 0: { steps: 6000, kg: 91 } });

  const shown = await call('GET', '/api/user/userdata?googleId=u1');
  assert.equal(shown.weight, 188);
  await call('GET', '/api/sync-google-fit/u1');

  assert.deepEqual(stored(await day()), { steps: 6000, weight: 188, stepsSource: 'google-fit', weightSource: 'manual' });
  assert.equal((await day(-1)).steps, 7000);
  assert.equal((await day(-1)).weight, 189);
  assert.deepEqual(dayOrigins(await day(-1)), { stepsSource: 'google-fit', activitySource: null, weightSource: 'manual' });
  assert.equal((await ChallengeParticipant.findOne({ userId: 'u1' })).lastWeight, 188);
  assert.equal((await User.findOne({ googleId: 'u1' })).weight, 188);
});

test('Google Fit syncs record their own weight where none was typed', async () => {
  await googleFitUser();
  mockGoogleFit({ 0: { steps: 6000, kg: 90 } });
  await call('GET', '/api/user/userdata?googleId=u1');
  const both = { steps: 6000, weight: 198.42, stepsSource: 'google-fit', weightSource: 'google-fit' };
  assert.deepEqual(stored(await day()), both);
  await call('GET', '/api/sync-google-fit/u1');
  assert.deepEqual(stored(await day()), both);
});

test('the nightly Google Fit pull and the Fitbit history keep a typed weight', async () => {
  const u = await googleFitUser();
  await seed(-1, { steps: 0, weight: 189, source: 'manual' });
  mockGoogleFit({ '-1': { steps: 7000 }, 0: { steps: 6000 } });
  await syncGoogleFitHistoryForUser(u, 3);
  assert.deepEqual(dayOrigins(await day(-1)), { stepsSource: 'google-fit', activitySource: null, weightSource: 'manual' });
  assert.deepEqual(dayOrigins(await day()), { stepsSource: 'google-fit', activitySource: null, weightSource: null });

  await seed(-2, { steps: 0, weight: 188, source: 'manual' });
  u.set({ fitbitAccessToken: 'f', fitbitRefreshToken: 'r', fitbitTokenExpiry: Date.now() + 5 * 86400e3 });
  const at = (n) => ymd(daysFromToday(n));
  global.fetch = async (url) => json(String(url).includes('/steps/')
    ? { 'activities-steps': [{ dateTime: at(-3), value: '4000' }, { dateTime: at(-2), value: '5000' }] }
    : { weight: [{ date: at(-3), weight: 191 }, { date: at(-2), weight: 192 }] });
  await syncFitbitHistory(u, daysFromToday(-3), daysFromToday(-2));
  assert.deepEqual(stored(await day(-3)), { steps: 4000, weight: 191, stepsSource: 'fitbit', weightSource: 'fitbit' });
  assert.equal((await day(-2)).weight, 188);
  assert.deepEqual(dayOrigins(await day(-2)), { stepsSource: 'fitbit', activitySource: null, weightSource: 'manual' });
});

test('opening the app as a Fitbit User keeps a weight typed today', async () => {
  await user({ dataSource: 'fitbit', fitbitAccessToken: 'f', fitbitRefreshToken: 'r', fitbitTokenExpiry: Date.now() + 5 * 86400e3 });
  const c = await join({ mode: 'classic' });
  await typeWeight(c, 188);
  global.fetch = async (url, opts) => {
    if (!String(url).includes('api.fitbit.com')) return realFetch(url, opts);
    return json(String(url).includes('/steps/')
      ? { 'activities-steps': [{ dateTime: ymd(daysFromToday(0)), value: '4000' }] }
      : { weight: [{ date: ymd(daysFromToday(0)), weight: 192 }] });
  };
  assert.equal((await call('GET', '/api/user/userdata?googleId=u1')).weight, 188);
  assert.deepEqual(stored(await day()), { steps: 4000, weight: 188, stepsSource: 'fitbit', weightSource: 'manual' });
  assert.equal((await User.findOne({ googleId: 'u1' })).weight, 188);
});

// --- App Admin routes -----------------------------------------------------------------

test('moving a typed weight to another day leaves both days their steps', async () => {
  await seed(-3, { steps: 8000, weight: 188, stepsSource: 'whoop', weightSource: 'manual' });
  await seed(-4, { steps: 7000, weight: 195, stepsSource: 'google-health', weightSource: 'google-health' });
  await call('POST', '/api/admin/fix-weight-date', { userId: 'u1', oldDate: ymd(daysFromToday(-3)), newDate: ymd(daysFromToday(-4)) }, 'admin-google-id');
  assert.deepEqual(stored(await day(-4)), { steps: 7000, weight: 188, stepsSource: 'google-health', weightSource: 'manual' });
  assert.deepEqual(stored(await day(-3)), { steps: 8000, weight: undefined, stepsSource: 'whoop', weightSource: undefined });

  await seed(-6, { steps: 0, weight: 189, source: 'manual' });
  await call('POST', '/api/admin/fix-weight-date', { userId: 'u1', oldDate: ymd(daysFromToday(-6)), newDate: ymd(daysFromToday(-5)) }, 'admin-google-id');
  assert.equal(await day(-6), null, 'a day with only that weight goes');
  assert.deepEqual(dayOrigins(await day(-5)), { stepsSource: null, activitySource: null, weightSource: 'manual' });
});

test('a weight an App Admin adds counts as typed', async () => {
  await seed(-3, { steps: 8000, stepsSource: 'whoop' });
  await call('POST', '/api/admin/add-historical-weight', { userId: 'u1', weight: 188, date: daysFromToday(-3).toISOString() }, 'admin-google-id');
  assert.deepEqual(stored(await day(-3)), { steps: 8000, weight: 188, stepsSource: 'whoop', weightSource: 'manual' });
});

// --- reading --------------------------------------------------------------------------

test('latest-weight says where the weight came from, not the steps', async () => {
  await seed(-1, { steps: 9000, weight: 190, stepsSource: 'google-health', weightSource: 'whoop' });
  assert.equal((await call('GET', '/api/user/latest-weight/u1')).source, 'whoop');
  await seed(0, { steps: 9000, weight: 188, stepsSource: 'whoop', weightSource: 'manual' });
  assert.equal((await call('GET', '/api/user/latest-weight/u1')).source, 'manual');
});

// --- scoring --------------------------------------------------------------------------

test('a day with steps and a typed weight scores and finalizes like any other', async () => {
  const c = await join();
  await seed(-4, { steps: 8000, weight: 199, stepsSource: 'whoop', weightSource: 'manual' });
  await seed(-5, { steps: 8000, weight: 199, source: 'manual' });
  await seed(-6, { steps: 0, weight: 199, stepsSource: 'whoop', weightSource: 'manual' });
  assert.equal(await finalizeV2Days([c]), 3);
  const { days } = await scoreParticipant(c, await ChallengeParticipant.findOne({ userId: 'u1' }));
  const steps = (offset) => days.find((d) => d.date === ymd(daysFromToday(offset))).steps;
  assert.deepEqual([steps(-4), steps(-5), steps(-6)], [8000, 8000, 0]);
});

test('a day with only a weight has no step data, so it never finalizes', async () => {
  const c = await join();
  await seed(-3, { steps: 0, weight: 199, source: 'manual' });
  await typeWeight(c, 198, -4);
  // Workouts arrived without steps: still no step data, until the Data Source reports it.
  await typeWeight(c, 198, -5);
  await sync(-5, { effortPoints: 20, moderateMinutes: 20, vigorousMinutes: 0, strengthSessions: 0 }, 'whoop');
  assert.equal((await day(-5)).activitySource, 'whoop');
  assert.equal(await finalizeV2Days([c]), 0);
  await recordDayOrigins({ apply: true, log: () => {} });
  assert.equal(await finalizeV2Days([c]), 0);
  const { days } = await scoreParticipant(c, await ChallengeParticipant.findOne({ userId: 'u1' }));
  for (const offset of [-3, -4, -5]) assert.equal(days.find((d) => d.date === ymd(daysFromToday(offset))).steps, null);
  await sync(-5, { steps: 7000 }, 'whoop');
  assert.equal(await finalizeV2Days([c]), 1);
});

// --- the one-time script (activity) ---

test('the script records where activity came from, which was never a Legacy Source', async () => {
  await seed(-1, { steps: 5000, effortPoints: 10, source: 'whoop' });
  await seed(-2, { steps: 5000, effortPoints: 10, stepsSource: 'google-fit' });
  await seed(-3, { steps: 5000, effortPoints: 0, source: 'whoop', finalized: true });
  await recordDayOrigins({ apply: true, log: () => {} });
  const origins = async (offset) => { const { stepsSource, activitySource } = await day(offset); return [stepsSource, activitySource]; };
  assert.deepEqual(await origins(-1), ['whoop', 'whoop']);
  assert.deepEqual(await origins(-2), ['google-fit', 'unknown']);
  assert.deepEqual(await origins(-3), ['whoop', undefined]);
});

// --- the one-time script --------------------------------------------------------------

test('the script records the origins of old days without guessing, and is safe to run twice', async () => {
  const old = [
    [{ steps: 5000, weight: 190, source: 'whoop' }, 'whoop', 'whoop'],
    [{ steps: 5000, source: 'google-fit', finalized: true }, 'google-fit', undefined],
    [{ steps: null, weight: 190, source: 'google-health' }, undefined, 'google-health'],
    [{ steps: 0, weight: 190, source: 'manual' }, undefined, 'manual'],
    [{ steps: 5000, weight: 190, source: 'manual' }, 'unknown', 'manual'],
    [{ steps: 5000, weight: 190, source: 'sync' }, 'unknown', 'unknown'],
    [{ steps: 5000, weight: 190, stepsSource: 'whoop', source: 'manual' }, 'whoop', 'manual'],
    [{ steps: 5000, weight: 190, stepsSource: 'whoop', weightSource: 'manual' }, 'whoop', 'manual'],
  ];
  for (const [i, [row]] of old.entries()) await seed(-i - 1, row);
  const all = () => FitnessHistory.find({ userId: 'u1' }).sort({ date: -1 }).lean();
  const before = await all();
  const lines = [];
  const run = (apply) => recordDayOrigins({ apply, log: (l) => lines.push(l) });

  const dry = await run(false);
  assert.equal(dry.days, 7);
  assert.deepEqual(await all(), before, 'a dry run changes nothing');

  assert.equal((await run(true)).days, 7);
  const now = await all();
  now.forEach((row, i) => {
    const { stepsSource, weightSource, ...rest } = row;
    assert.deepEqual([stepsSource, weightSource], old[i].slice(1), `day ${i}`);
    const { stepsSource: s, weightSource: w, ...restBefore } = before[i];
    assert.deepEqual(rest, restBefore, 'nothing else changes');
  });
  assert.equal((await run(true)).days, 0);
  assert.deepEqual(await all(), now);
  assert.ok(!lines.join('\n').includes('190'), 'no weights in the output');
});

test('a Finalized Day is protected inside the transaction that finalized it', async () => {
  const userId = 'same-transaction';
  const date = daysFromToday(-5);
  await FitnessHistory.create({ userId, date, steps: 5000, stepsSource: 'whoop' });
  await mongoose.connection.transaction(async (session) => {
    await FitnessHistory.updateOne({ userId, date }, { $set: { finalized: true } }, { session });
    await FitnessHistory.updateOne({ userId, date }, { $set: { steps: 9000 } }, { session });
  });
  assert.equal((await FitnessHistory.findOne({ userId, date }).lean()).steps, 5000);
});

// --- a day without step data is missing, not 0 steps ------------------------------------

const shownToday = async () => (await call('GET', '/api/user/userdata?googleId=u1')).steps;
const shownHistory = async () => Object.fromEntries((await call('GET', '/api/user/fitness-history/u1')).map((r) => [ymd(new Date(r.date)), r.steps]));

for (const dataSource of ['google-health', 'whoop', 'oura', 'none', 'fitbit', 'google-fit']) {
  test(`${dataSource}: today shows as missing until steps are reported, and a reported 0 as 0`, async () => {
    await user({ dataSource, steps: 0 }); // what midnight leaves
    assert.equal(await shownToday(), null);
    await seed(0, { steps: 0, weight: 188, weightSource: 'manual' });
    assert.equal(await shownToday(), null, 'the 0 of a day where only a weight was typed');
    await FitnessHistory.updateOne({ userId: 'u1' }, { $set: { stepsSource: dataSource === 'none' ? 'whoop' : dataSource } });
    assert.equal(await shownToday(), 0);
    await User.updateOne({ googleId: 'u1' }, { $set: { steps: 4000 } });
    assert.equal(await shownToday(), 4000);
  });
}

test('the history shows days without step data as missing', async () => {
  await user({ dataSource: 'oura' });
  await seed(-1, { steps: null });
  await seed(-2, { steps: 0, weight: 188, weightSource: 'manual' });
  await seed(-3, { steps: 0, stepsSource: 'oura' });
  await seed(-4, { steps: 5000, stepsSource: 'oura' });
  const at = (n) => ymd(daysFromToday(n));
  assert.deepEqual(await shownHistory(), { [at(-1)]: null, [at(-2)]: null, [at(-3)]: 0, [at(-4)]: 5000 });
});

test('live updates and signing in again agree with it', async () => {
  const { broadcastUserUpdate } = require('../routes/realtime');
  await user({ dataSource: 'oura', steps: 0 });
  const events = await fetch(`${app.base}/api/realtime/events/u1?token=${sign('u1')}`);
  const reader = events.body.getReader();
  let text = '';
  const next = async () => {
    for (;;) {
      const found = text.match(/data: (.*)\n\n/);
      if (found) {
        text = text.slice(found.index + found[0].length);
        return JSON.parse(found[1]).data.steps;
      }
      text += new TextDecoder().decode((await reader.read()).value);
    }
  };
  try {
    assert.equal(await next(), null);
    broadcastUserUpdate('u1', { steps: 0 }); // as at midnight
    assert.equal(await next(), null);
    broadcastUserUpdate('u1', { steps: 4000 });
    assert.equal(await next(), 4000);
  } finally {
    await reader.cancel();
  }
  assert.equal((await call('GET', '/api/user-data/u1')).steps, null);
});
