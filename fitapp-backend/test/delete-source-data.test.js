// "Delete my data" for Google Health and WHOOP (#45, docs/adr/0006), through the HTTP API
// with fake source servers.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { sign, startApp } = require('./helpers');
const { connectTestDb, resetTestDb, disconnectTestDb, daysFromToday, ymd } = require('./db');
const User = require('../models/User');
const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const ChatMessage = require('../models/ChatMessage');
const FitnessHistory = require('../models/FitnessHistory');
const SourceLock = require('../models/SourceLock');
const health = require('../services/health');
const { GOOGLE_HEALTH_SCOPES } = require('../config/healthSources');

let app;
const realFetch = global.fetch;
let calls;
let whoop; // what the fake WHOOP answers

const json = (body, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
async function fakeSources(url, opts = {}) {
  const u = new URL(String(url));
  if (u.hostname === '127.0.0.1') return realFetch(url, opts);
  const path = `${opts.method || 'GET'} ${u.pathname}`;
  calls.push({ path, auth: opts.headers?.Authorization, body: String(opts.body || '') });
  if (whoop[path]) return whoop[path](u, opts);
  if (path === 'POST /oauth/oauth2/token') {
    return json({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600, scope: 'read:cycles read:workout read:body_measurement read:profile offline' });
  }
  if (path === 'GET /developer/v2/cycle') {
    // One 7000-step cycle for each of the last 30 days.
    return json({ records: Array.from({ length: 30 }, (_, i) => ({ start: new Date(daysFromToday(-i).getTime() + 3600e3).toISOString(), end: new Date(daysFromToday(-i).getTime() + 20 * 3600e3).toISOString(), timezone_offset: '-05:00', step_count: 7000 })) });
  }
  if (path === 'GET /developer/v2/activity/workout') return json({ records: [] });
  if (path === 'GET /developer/v2/user/measurement/body') return json({ weight_kilogram: 90 });
  if (path === 'GET /developer/v2/user/profile/basic') return json({ user_id: 7 });
  if (path === 'DELETE /developer/v2/user/access') return json(null, 204);
  if (path === 'POST /token') return json({ access_token: 'gh-new', refresh_token: 'gh-new-r', expires_in: 3600, scope: GOOGLE_HEALTH_SCOPES.join(' ') });
  return json({});
}

before(async () => {
  process.env.WHOOP_ENABLED = 'true';
  process.env.GOOGLE_HEALTH_ENABLED = 'true';
  process.env.WHOOP_CLIENT_ID = 'whoop-client';
  process.env.WHOOP_CLIENT_SECRET = 'whoop-secret';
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
  calls = [];
  whoop = {};
  global.fetch = fakeSources;
});

const call = async (method, path, body, userId = 'u1') => {
  const res = await realFetch(app.base + path, {
    method, redirect: 'manual',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sign(userId)}` },
    ...(body && { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const preview = (source = 'whoop', query = '') => call('GET', `/api/source-data/${source}${query}`);
const del = (source = 'whoop', query = '') => call('DELETE', `/api/source-data/${source}${query}`);
const deleted = async (...args) => {
  const res = await del(...args);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
};

const WHOOP = {
  whoopAccessToken: 'wh-access', whoopRefreshToken: 'wh-refresh', whoopTokenExpiry: Date.now() + 86400e3,
  whoopUserId: '7', whoopConnectedAt: new Date('2026-01-01'),
};
const GOOGLE = {
  googleHealthAccessToken: 'gh-access', googleHealthRefreshToken: 'gh-refresh', googleHealthTokenExpiry: Date.now() + 86400e3,
  googleHealthConnectedAt: new Date('2026-01-01'), oauthType: 'google',
};
const user = (fields = {}) => User.create({ googleId: 'u1', name: 'Ann', email: 'ann@example.com', dataSource: 'whoop', ...WHOOP, ...fields });
const storedUser = () => User.findOne({ googleId: 'u1' }).lean();
const seed = (offset, fields) => FitnessHistory.create({ userId: 'u1', date: daysFromToday(offset), ...fields });
const day = (offset) => FitnessHistory.findOne({ userId: 'u1', date: daysFromToday(offset) }).lean();
const at = (offset) => ymd(daysFromToday(offset));

async function challenge({ name = 'Spring', from = -10, to = 10, mode = 'classic', userId = 'u1', participant = {}, ...fields } = {}) {
  const c = await Challenge.create({
    name, scoringMode: mode, stepGoal: 10000, admin: 'other', participants: ['ann@example.com'],
    startDate: at(from), endDate: at(to), autoFreeze: true, ...fields,
  });
  if (userId) await ChallengeParticipant.create({ challengeId: String(c._id), userId, ...participant });
  return c;
}
const record = (c) => ChallengeParticipant.findOne({ challengeId: String(c._id), userId: 'u1' }).lean();
const leave = async (c) => assert.equal((await call('DELETE', `/api/leaderboard/${c._id}/participants/u1`)).status, 200);

// --- what goes and what stays ---------------------------------------------------------

test('steps, activity and weight each go by their own origin', async () => {
  await user();
  await seed(-20, { steps: 8000, effortPoints: 30, weight: 190, stepsSource: 'whoop', activitySource: 'whoop', weightSource: 'whoop', finalized: true });
  await seed(-21, { steps: 8000, weight: 188, stepsSource: 'whoop', weightSource: 'manual', finalized: true });
  await seed(-22, { steps: 6000, effortPoints: 30, strengthSessions: 1, stepsSource: 'google-health', activitySource: 'whoop', finalized: true });
  await seed(-23, { steps: 6000, effortPoints: 30, stepsSource: 'whoop', activitySource: 'google-health' });
  await seed(-24, { steps: 6000, effortPoints: 30, weight: 189, stepsSource: 'google-health', activitySource: 'google-health', weightSource: 'google-health', finalized: true });
  await seed(-25, { steps: 6000, weight: 187, source: 'manual' }); // an old day: typed weight, steps from anywhere
  await seed(-26, { steps: null, effortPoints: 0, finalized: true }); // synced, but nothing that day
  await seed(-27, { steps: 6000, source: 'google-fit', effortPoints: 30 }); // Google Fit never had activity

  await deleted();

  assert.equal(await day(-20), null);
  for (const [offset, weight] of [[-21, 188], [-25, 187]]) {
    const row = await day(offset);
    assert.deepEqual([row.steps, row.weight, row.weightSource, row.stepsSource, row.source, row.finalized], [null, weight, 'manual', undefined, undefined, undefined]);
  }
  const stepsLeft = await day(-22);
  assert.deepEqual([stepsLeft.steps, stepsLeft.stepsSource, stepsLeft.effortPoints, stepsLeft.strengthSessions, stepsLeft.activitySource, stepsLeft.finalized],
    [6000, 'google-health', undefined, undefined, undefined, undefined]);
  const activityLeft = await day(-23);
  assert.deepEqual([activityLeft.steps, activityLeft.stepsSource, activityLeft.effortPoints, activityLeft.activitySource], [null, undefined, 30, 'google-health']);
  const other = await day(-24);
  assert.deepEqual([other.steps, other.effortPoints, other.weight, other.finalized], [6000, 30, 189, true], 'another source\'s day is untouched');
  assert.equal(await day(-26), null, 'no empty, locked day is left');
  assert.deepEqual([(await day(-27)).steps, (await day(-27)).effortPoints], [6000, undefined]);
});

test('workouts synced on a day with another source\'s steps are deleted with their own source', async () => {
  await user({ ...GOOGLE });
  await health.writeRows('u1', [{ date: at(-20), steps: 9000 }], 'google-health');
  await health.writeRows('u1', [{ date: at(-20), effortPoints: 40, moderateMinutes: 40, vigorousMinutes: 0, strengthSessions: 0 }], 'whoop');
  await deleted('google-health');
  assert.deepEqual([(await day(-20)).steps, (await day(-20)).effortPoints], [null, 40]);
  await deleted('whoop');
  assert.equal(await day(-20), null);
});

test('steps from another source on a day keep the workouts\' own origin', async () => {
  await user();
  await health.writeRows('u1', [{ date: at(-20), steps: 100, effortPoints: 40 }], 'whoop');
  await health.writeRows('u1', [{ date: at(-20), steps: 9000 }], 'google-health');
  await deleted('whoop');
  assert.deepEqual([(await day(-20)).steps, (await day(-20)).effortPoints], [9000, undefined]);
});

test('the locked origin of a Finalized Day\'s activity can\'t be changed by a sync', async () => {
  await user();
  await seed(-20, { steps: 9000, effortPoints: 30, stepsSource: 'google-health', activitySource: 'google-health', finalized: true });
  await health.writeRows('u1', [{ date: at(-20), steps: 1, effortPoints: 1 }], 'whoop');
  assert.equal((await day(-20)).activitySource, 'google-health');
});

test('weights that may have been typed in go only if the User says so', async () => {
  await user({ weight: 191 });
  await seed(-20, { steps: 5000, weight: 191, source: 'sync' });
  await seed(-21, { weight: 190, weightSource: 'whoop' });

  const shown = (await preview()).body;
  assert.deepEqual([shown.days, shown.unknownDays, shown.weights, shown.unknownWeights], [1, 1, 1, 1]);
  await deleted();
  assert.equal((await day(-20)).weight, 191);
  assert.equal((await day(-20)).steps, null);
  assert.equal((await storedUser()).weight, 191);

  await deleted('whoop', '?unknownWeights=true');
  assert.equal(await day(-20), null);
  assert.equal((await storedUser()).weight, undefined);
});

test('the preview counts what goes and what stays, and changes nothing', async () => {
  await user();
  await seed(-20, { steps: 8000, weight: 190, stepsSource: 'whoop', weightSource: 'whoop' });
  await seed(-21, { steps: 8000, weight: 188, stepsSource: 'google-health', weightSource: 'manual' });
  const old = await challenge({ from: -40, to: -15, officialResultAt: daysFromToday(-14) });
  await card(old, 'stepGoalCard', { key: `step-goal:${old._id}:u1:${at(-20)}` });
  const before = await FitnessHistory.find().lean();
  assert.deepEqual((await preview()).body, { days: 1, unknownDays: 0, weights: 1, unknownWeights: 0, typedWeights: 1, cards: 1, blocking: [] });
  assert.deepEqual(await FitnessHistory.find().lean(), before);
  assert.equal(await ChatMessage.countDocuments(), 1);
});

// --- the User and the connection ------------------------------------------------------

test('tokens, connection details and copies on the User go, and the connection ends at the source', async () => {
  await user({ steps: 8000, weight: 190, profileWeightLbs: 190, whoopLastError: 'x', whoopOAuthState: 'abcdefgh', whoopOAuthStateExpiry: new Date(), lastSync: new Date(), maxHeartRate: 180 });
  await seed(0, { steps: 8000, weight: 190, stepsSource: 'whoop', weightSource: 'whoop' });
  await seed(-3, { weight: 188, weightSource: 'manual' });
  assert.deepEqual(await deleted(), { dataSource: 'none', steps: 0, weight: 188, lastSync: null });
  const u = await storedUser();
  assert.deepEqual(Object.keys(u).filter((f) => /whoop|profileWeight|lastSync/.test(f)), []);
  assert.deepEqual([u.steps, u.weight, u.dataSource, u.maxHeartRate], [0, 188, 'none', 180]);
  assert.deepEqual(calls.map((c) => [c.path, c.auth]), [['DELETE /developer/v2/user/access', 'Bearer wh-access']]);
});

test('an expired token is refreshed to end the connection, but never stored again', async () => {
  await user({ whoopTokenExpiry: 1 });
  await deleted();
  assert.equal(calls.at(-1).auth, 'Bearer new-access');
  assert.equal((await storedUser()).whoopAccessToken, undefined);
});

test('Google Health: the token is revoked, and WHOOP becomes the active source if it is connected', async () => {
  await user({ ...GOOGLE, dataSource: 'google-health' });
  await seed(-1, { steps: 5000, stepsSource: 'google-health' });
  await seed(-2, { steps: 5000, stepsSource: 'whoop' });
  assert.equal((await deleted('google-health')).dataSource, 'whoop');
  const u = await storedUser();
  assert.deepEqual(Object.keys(u).filter((f) => /googleHealth|oauthType/.test(f)), []);
  assert.ok(u.whoopRefreshToken);
  assert.ok(calls.some((c) => c.path === 'POST /revoke' && c.body === 'token=gh-refresh'));
  assert.equal((await day(-2)).steps, 5000);
});

test('Oura becomes the active source if it is connected, unless it is switched off', async () => {
  for (const [enabled, expected] of [['true', 'oura'], ['false', 'none']]) {
    process.env.OURA_ENABLED = enabled;
    await User.deleteMany();
    await user({ ouraRefreshToken: 'ou-refresh', ouraConnectedAt: new Date() });
    assert.equal((await deleted()).dataSource, expected);
    assert.ok((await storedUser()).ouraRefreshToken);
  }
  delete process.env.OURA_ENABLED;
});

test('deleting a source that isn\'t active changes nothing about the active one', async () => {
  await user({ ...GOOGLE, dataSource: 'google-health', steps: 4000 });
  await seed(0, { steps: 4000, stepsSource: 'google-health' });
  await deleted('whoop');
  const u = await storedUser();
  assert.deepEqual([u.dataSource, u.oauthType, u.steps], ['google-health', 'google', 4000]);
  assert.ok(u.googleHealthRefreshToken);
});

for (const [what, answer] of [['fails', () => json({ error: 'boom' }, 500)], ['can\'t be reached', () => { throw new Error('down'); }], ['never answers', () => new Promise(() => {})]]) {
  test(`the deletion goes through when the source ${what}`, async () => {
    whoop['DELETE /developer/v2/user/access'] = answer;
    await user();
    await seed(-1, { steps: 5000, stepsSource: 'whoop' });
    await deleted();
    assert.equal(await day(-1), null);
    assert.equal((await storedUser()).whoopRefreshToken, undefined);
  });
}

test('the button is offered for a source with data or a connection, also after disconnecting', async () => {
  const offered = async () => (await call('GET', '/api/user/datasource?googleId=u1')).body.sourcesWithData;
  await user({ whoopAccessToken: undefined, whoopRefreshToken: undefined, whoopUserId: undefined, whoopConnectedAt: undefined });
  assert.deepEqual(await offered(), []);
  await seed(-1, { steps: 5000, stepsSource: 'google-health' });
  await User.updateOne({ googleId: 'u1' }, { $set: { whoopRefreshToken: 'r', whoopConnectedAt: new Date() } });
  assert.deepEqual(await offered(), ['google-health', 'whoop']);
  await deleted('google-health');
  assert.deepEqual(await offered(), ['whoop']);

  await seed(-1, { steps: 5000, stepsSource: 'whoop' });
  await call('POST', '/api/auth/whoop/disconnect', {});
  assert.equal((await day(-1)).steps, 5000, 'disconnecting only stops syncing');
  assert.deepEqual(await offered(), ['whoop']);
  await deleted();
  assert.deepEqual(await offered(), []);
});

test('only the signed-in User\'s own data, and only sources that can be deleted', async () => {
  await user();
  await seed(-1, { steps: 5000, stepsSource: 'whoop' });
  await FitnessHistory.create({ userId: 'u2', date: daysFromToday(-1), steps: 5000, stepsSource: 'whoop' });
  await User.create({ googleId: 'u2', name: 'Bob', ...WHOOP });
  assert.equal((await realFetch(`${app.base}/api/source-data/whoop`, { method: 'DELETE' })).status, 401);
  assert.equal((await realFetch(`${app.base}/api/source-data/whoop?googleId=u1`, { method: 'DELETE', headers: { 'x-bot-secret': process.env.BOT_PASSWORD } })).status, 403);
  for (const source of ['garmin', 'constructor']) assert.equal((await del(source)).status, 404);
  await call('DELETE', '/api/source-data/whoop?googleId=u1', { googleId: 'u1' }, 'u2');
  assert.equal((await day(-1)).steps, 5000);
  assert.equal(await FitnessHistory.countDocuments({ userId: 'u2' }), 0);
});

// --- blocking -------------------------------------------------------------------------

test('every Challenge that still uses the data blocks it, by name, and nothing changes', async () => {
  await user();
  await seed(-3, { steps: 5000, stepsSource: 'whoop' });
  await challenge({ name: 'By data' });
  await challenge({ name: 'By lock', mode: 'v2', from: 0 });
  await challenge({ name: 'Other days', from: -2 });
  await challenge({ name: 'Upcoming', from: 2, mode: 'v2' });
  await challenge({ name: 'Not mine', userId: 'u2' });
  const names = (res) => res.body.blocking.map((b) => b.name).sort();
  assert.deepEqual(names(await preview()), ['By data', 'By lock']);
  const res = await del();
  assert.equal(res.status, 409);
  assert.deepEqual(names(res), ['By data', 'By lock']);
  assert.match(res.body.error, /"By data"/);
  assert.equal((await day(-3)).steps, 5000);
  assert.ok((await storedUser()).whoopRefreshToken);
  assert.equal(calls.length, 0, 'still connected at the source');
});

for (const [what, row, blocked, withUnknown] of [
  ['steps of unknown origin', { steps: 5000, source: 'sync' }, true, true],
  ['workouts', { steps: 5000, stepsSource: 'google-health', effortPoints: 10, activitySource: 'whoop' }, true, true],
  ['a synced weight', { weight: 190, weightSource: 'whoop' }, true, true],
  ['a weight of unknown origin', { weight: 190, weightSource: 'unknown' }, false, true],
  ['a typed weight', { weight: 190, weightSource: 'manual' }, false, false],
  ['another source\'s steps', { steps: 5000, stepsSource: 'google-health' }, false, false],
]) {
  test(`a running Challenge with ${what}: ${blocked ? 'blocks' : withUnknown ? 'blocks only if ticked' : 'doesn\'t block'}`, async () => {
    await user();
    await challenge();
    await seed(-3, row);
    assert.equal((await preview()).body.blocking.length, blocked ? 1 : 0);
    assert.equal((await preview('whoop', '?unknownWeights=true')).body.blocking.length, withUnknown ? 1 : 0);
    assert.equal((await del('whoop', '?unknownWeights=true')).status, withUnknown ? 409 : 200);
  });
}

// Classic scores from the Starting Weight and the newest Weight Reading, whatever day they are from.
for (const [what, rows, participant, blocked, withUnknown] of [
  ['the Starting Weight', [[-7, 200, 'whoop'], [-6, 210, 'manual']], { startingWeight: 200, lastWeight: 210 }, true, true],
  ['the newest weight', [[-8, 200, 'manual'], [-7, 190, 'whoop']], { startingWeight: 200, lastWeight: 190 }, true, true],
  ['the only copy of the newest weight', [], { startingWeight: 200, lastWeight: 190 }, false, true],
  ['a Starting Weight of unknown origin', [[-7, 210, 'whoop'], [-6, 190, 'manual']], { startingWeight: 200, lastWeight: 190 }, false, true],
  ['a weight it doesn\'t score from', [[-8, 200, 'manual'], [-7, 195, 'whoop'], [-6, 190, 'manual']], { startingWeight: 200, lastWeight: 190 }, false, false],
  ['the newest weight, without a Starting Weight', [[-7, 190, 'whoop']], { lastWeight: 190 }, false, false],
]) {
  test(`a running Classic Challenge, and ${what} from before it: ${blocked ? 'blocks' : withUnknown ? 'blocks only if ticked' : 'doesn\'t block'}`, async () => {
    await user();
    for (const [offset, weight, weightSource] of rows) await seed(offset, { weight, weightSource });
    const c = await challenge({ from: -5, participant });
    const names = async (query) => (await preview('whoop', query)).body.blocking.map((b) => b.name);
    assert.deepEqual(await names(''), blocked ? ['Spring'] : []);
    assert.deepEqual(await names('?unknownWeights=true'), withUnknown ? ['Spring'] : []);
    assert.equal((await del('whoop', withUnknown ? '?unknownWeights=true' : '')).status, withUnknown ? 409 : 200);
    if (!withUnknown) return;
    await leave(c);
    await deleted('whoop', '?unknownWeights=true');
  });
}

test('a Classic Challenge that hasn\'t started, or is over, doesn\'t block for its weights', async () => {
  await user();
  await seed(-30, { weight: 200, weightSource: 'whoop' });
  const participant = { startingWeight: 200, lastWeight: 200 };
  await challenge({ from: 1, participant });
  await challenge({ from: -20, to: -10, autoFreeze: undefined, participant });
  await challenge({ from: -20, to: -10, officialResultAt: daysFromToday(-9), participant });
  await deleted();
});

test('a Points v2 Starting Weight that may be the source\'s blocks if ticked', async () => {
  await user({ ...GOOGLE, dataSource: 'google-health' });
  await challenge({ mode: 'v2', from: -5, participant: { startingWeight: 200, startingWeightDate: at(-4), lockedSource: 'google-health' } });
  assert.equal((await preview()).body.blocking.length, 0);
  assert.equal((await del('whoop', '?unknownWeights=true')).status, 409);
});

test('the first and last day of a Challenge count, the days around it don\'t', async () => {
  await user();
  await challenge({ from: -5, to: 0 });
  await seed(-6, { steps: 5000, stepsSource: 'whoop' });
  assert.equal((await preview()).body.blocking.length, 0);
  for (const offset of [-5, 0]) {
    await seed(offset, { steps: 5000, stepsSource: 'whoop' });
    assert.equal((await preview()).body.blocking.length, 1);
    await FitnessHistory.deleteOne({ date: daysFromToday(offset) });
  }
});

test('deletion works right after leaving; the Source Lock stays and the User stays on the source', async () => {
  await user();
  const c = await challenge({ mode: 'v2' });
  await seed(-3, { steps: 5000, stepsSource: 'whoop' });
  assert.equal((await del()).status, 409);
  await leave(c);
  assert.equal((await deleted()).dataSource, 'whoop');
  assert.equal((await SourceLock.findOne({ userId: 'u1' })).lockedSource, 'whoop');
  assert.equal((await call('GET', '/api/auth/google-health/url')).status, 409, 'no way to switch');
  assert.equal((await call('GET', '/api/auth/whoop/url')).status, 200);
});

test('a due result is frozen first, so it doesn\'t block and keeps its score', async () => {
  await user();
  const c = await challenge({ mode: 'v2', from: -20, to: -5, weighInDay: undefined });
  await seed(-20, { steps: 10000, weight: 200, stepsSource: 'whoop', weightSource: 'whoop' });
  await seed(-6, { steps: 10000, weight: 190, stepsSource: 'whoop', weightSource: 'whoop' });
  await deleted();
  const p = await record(c);
  assert.ok((await Challenge.findById(c._id)).officialResultAt);
  assert.equal(p.weightLossPercentage, 5);
  assert.ok(p.points > 0);
  assert.deepEqual([p.startingWeight, p.startingWeightDate, p.finalWeight, p.lastWeight], [undefined, undefined, undefined, undefined]);
});

test('a Challenge in its last 48 hours still blocks', async () => {
  await user();
  await challenge({ mode: 'v2', from: -20, to: -1 });
  assert.equal((await del()).status, 409);
});

// --- closed Challenges ----------------------------------------------------------------

for (const [what, fields] of [['with an Official Result', { officialResultAt: daysFromToday(-29) }], ['that ended without one', { autoFreeze: undefined }]]) {
  for (const mode of ['classic', 'v2']) {
    test(`a ${mode} Challenge ${what} keeps points, rank and percentage through later views, syncs and saves`, async () => {
      await user({ weight: 180, steps: 12000, dataSource: 'whoop' });
      await User.create({ googleId: 'u2', name: 'Bob' });
      await seed(-60, { steps: 12000, weight: 200, stepsSource: 'whoop', weightSource: 'whoop' });
      await seed(-31, { steps: 12000, weight: 180, stepsSource: 'whoop', weightSource: 'whoop' });
      const c = await challenge({
        mode, from: -60, to: -30, ...fields,
        participant: {
          startingWeight: 200, startingWeightDate: at(-60), lastWeight: 180, finalWeight: 180, lastStepCount: 12000, lastStepDate: daysFromToday(-31),
          weightLossPoints: mode === 'v2' ? 50 : 10, stepGoalPoints: 2, points: mode === 'v2' ? 52 : 12, totalPoints: 52,
        },
      });
      // The engine's own number for these weights, so that the percentage is known.
      if (mode === 'v2') {
        const { WEIGHT_POINTS_PER_PCT, WEIGHT_MAX_PCT_PER_WEEK } = require('../config/scoringV2');
        const points = Math.round(WEIGHT_POINTS_PER_PCT * Math.min(10, WEIGHT_MAX_PCT_PER_WEEK * 5) + 1e-9);
        await ChallengeParticipant.updateOne({ challengeId: String(c._id) }, { $set: { weightLossPoints: points, lockedSource: 'whoop' } });
      }
      await ChallengeParticipant.create({ challengeId: String(c._id), userId: 'u2', points: 20 });
      const standings = async () => (await call('GET', `/api/leaderboard/${c._id}/standings`)).body.standings;
      const before = await standings();
      assert.equal(before.find((r) => r.userId === 'u1').weightLossPercentage, 10);

      await deleted();
      const gone = async () => {
        const p = await record(c);
        assert.deepEqual([p.startingWeight, p.startingWeightDate, p.finalWeight, p.lastWeight, p.lastStepCount, p.lastStepDate].map((v) => v ?? null), Array(6).fill(null));
      };
      await gone();
      assert.deepEqual(await standings(), before);
      await call('POST', `/api/update-participant/${c._id}/u1`);
      await call('GET', `/api/challenge/${c._id}/participant/u1`);
      await call('GET', '/api/user-challenges/u1');
      assert.deepEqual(await standings(), before);
      const text = JSON.stringify([await User.find().lean(), await ChallengeParticipant.find().lean(), await FitnessHistory.find().lean()]);
      assert.doesNotMatch(text, /:(200|180)\b/, 'the deleted weights are nowhere any more');
    });
  }
}

test('copies of a typed weight stay, and an open Challenge falls back to the newest weight left', async () => {
  await user({ weight: 185 });
  await seed(-40, { weight: 200, weightSource: 'manual' });
  await seed(-30, { weight: 190, weightSource: 'whoop' });
  await seed(-20, { weight: 195, weightSource: 'google-health' });
  await seed(-15, { weight: 185, weightSource: 'whoop' });
  const closed = await challenge({
    from: -40, to: -30, officialResultAt: daysFromToday(-29),
    participant: { startingWeight: 200, finalWeight: 190, lastWeight: 195, weightLossPercentage: 5, weightLossPoints: 5, points: 5 },
  });
  const open = await challenge({ from: 3, participant: { startingWeight: 200, lastWeight: 185 } });
  await deleted();
  const c = await record(closed);
  assert.deepEqual([c.startingWeight, c.finalWeight, c.lastWeight, c.weightLossPercentage, c.points], [200, undefined, 195, 5, 5]);
  const o = await record(open);
  assert.deepEqual([o.startingWeight, o.lastWeight], [200, 195]);
  assert.equal((await storedUser()).weight, 195);
});

const typeWeight = async (c, weight, offset = 0) => assert.equal(
  (await call('PUT', `/api/challenge/${c._id}/participant/u1/weight`, { weight, date: at(offset) })).status, 200);

test('a Starting Weight typed over on the same day stays unless the User says so', async () => {
  await user();
  await seed(-20, { weight: 205, weightSource: 'whoop' });
  const c = await challenge({ from: -5 });
  await typeWeight(c, 200);
  await typeWeight(c, 190);
  assert.equal((await record(c)).startingWeight, 200);
  assert.equal((await preview()).body.unknownWeights, 1);
  await deleted();
  assert.deepEqual([(await record(c)).startingWeight, (await record(c)).lastWeight, (await storedUser()).weight], [200, 190, 190]);
});

test('a Starting Weight set by an App Admin stays unless the User says so', async () => {
  await user();
  await seed(-20, { weight: 205, weightSource: 'whoop' });
  await seed(-1, { weight: 190, weightSource: 'manual' });
  const c = await challenge({ from: -5, participant: { startingWeight: 201, lastWeight: 190 } });
  const res = await call('POST', '/api/admin/update-starting-weight', { userId: 'u1', challengeId: String(c._id), startingWeight: 199 }, 'admin-google-id');
  assert.equal(res.status, 200);
  assert.equal((await preview()).body.unknownWeights, 1);
  await deleted();
  assert.equal((await record(c)).startingWeight, 199);
});

test('copies that match no stored weight count once each, and go only if the User says so', async () => {
  await user({ weight: 189.5 });
  await seed(-20, { weight: 191, weightSource: 'whoop' });
  await seed(-19, { weight: 192, weightSource: 'manual' });
  await seed(-18, { weight: 193, weightSource: 'unknown' });
  const c = await challenge({
    from: -30, to: -20, officialResultAt: daysFromToday(-19),
    participant: { startingWeight: 193, finalWeight: 189.5, lastWeight: 190.1, weightLossPercentage: 2, points: 2 },
  });
  for (const query of ['', '?unknownWeights=true']) assert.equal((await preview('whoop', query)).body.unknownWeights, 3, 'the day, 189.5 and 190.1');
  const copies = async () => {
    const p = await record(c);
    return [p.startingWeight, p.finalWeight, p.lastWeight, (await storedUser()).weight];
  };
  await deleted();
  assert.deepEqual(await copies(), [193, 189.5, 190.1, 189.5]);

  // Still offered, now under Google Fit, until the User deletes them.
  const offered = async () => (await call('GET', '/api/user/datasource?googleId=u1')).body.sourcesWithData;
  await FitnessHistory.deleteOne({ date: daysFromToday(-18) });
  assert.deepEqual(await offered(), ['google-fit']);
  assert.equal((await preview('google-fit')).body.unknownWeights, 3);
  await deleted('google-fit', '?unknownWeights=true');
  assert.deepEqual(await copies(), [undefined, undefined, undefined, 192]);
  assert.deepEqual([(await record(c)).weightLossPercentage, (await record(c)).points], [2, 2]);
  assert.deepEqual(await offered(), []);
});

for (const [source, other] of [['whoop', 'oura'], ['oura', 'whoop']]) {
  test(`deleting ${source} data keeps the weight of the ${other} profile, days and hand-typed weights`, async () => {
    const PROFILE = { whoop: 'profileWeightLbs', oura: 'ouraProfileWeightLbs' };
    const closed = { from: -30, to: -20, officialResultAt: daysFromToday(-19) };
    await user({ weight: 180, [PROFILE[source]]: 170, [PROFILE[other]]: 180 });
    const c = await challenge({ ...closed, participant: { startingWeight: 180, finalWeight: 170, lastWeight: 190 } });
    await seed(-20, { steps: 5000, stepsSource: source, weight: 190, weightSource: 'manual' });
    await seed(-21, { steps: 6000, stepsSource: other, effortPoints: 10, activitySource: other, weight: 181, weightSource: other });
    await seed(-22, { steps: 7000, stepsSource: 'google-health', weight: 182, weightSource: source });
    assert.equal((await preview(source)).body.unknownWeights, 0, 'both profile weights have a known source');
    await deleted(source);
    const u = await storedUser();
    assert.deepEqual([u.weight, u[PROFILE[source]], u[PROFILE[other]]], [180, undefined, 180]);
    const p = await record(c);
    assert.deepEqual([p.startingWeight, p.finalWeight, p.lastWeight], [180, undefined, 190]);
    assert.deepEqual([(await day(-20)).steps, (await day(-20)).weight], [null, 190]);
    const kept = await day(-21);
    assert.deepEqual([kept.steps, kept.effortPoints, kept.weight], [6000, 10, 181]);
    assert.deepEqual([(await day(-22)).steps, (await day(-22)).weight], [7000, undefined]);
  });
}

test('a weight that came from the Oura profile is not offered as possible Google Fit data', async () => {
  await user({ dataSource: 'oura', weight: 180, ouraProfileWeightLbs: 180 });
  assert.deepEqual((await call('GET', '/api/user/datasource?googleId=u1')).body.sourcesWithData, ['whoop', 'oura']);
});

test('a copy of the weight in the WHOOP profile belongs to WHOOP', async () => {
  await user({ ...GOOGLE, weight: 187, profileWeightLbs: 187 });
  assert.equal((await preview('google-health')).body.unknownWeights, 0);
  await deleted('google-health', '?unknownWeights=true');
  assert.equal((await storedUser()).weight, 187);
  assert.equal((await preview()).body.unknownWeights, 0);
  await deleted();
  assert.equal((await storedUser()).weight, undefined);
});

// --- cards ----------------------------------------------------------------------------

async function card(c, messageType, { key, userId = 'u1', posted = daysFromToday(-1), isBot = true, cardData } = {}) {
  return ChatMessage.create({ challengeId: String(c._id), sender: 'Bot', message: messageType, messageType, isBot, userId, announcementKey: key, timestamp: new Date(posted.getTime() + 9 * 3600e3), cardData });
}

test('cards about the deleted days go, in every Challenge, also one the User left', async () => {
  await user();
  await seed(-20, { steps: 12000, weight: 190, stepsSource: 'whoop', weightSource: 'whoop' });
  await seed(-19, { steps: 12000, weight: 189, stepsSource: 'google-health', weightSource: 'manual' });
  const done = await challenge({ from: -29, to: -15, officialResultAt: daysFromToday(-14) });
  const left = await challenge({ from: -29, to: 5, userId: null });
  const goes = [
    await card(done, 'stepGoalCard', { key: `step-goal:${done._id}:u1:${at(-20)}` }),
    await card(left, 'goalBonusCard', { key: `goal-bonus:${left._id}:u1:${at(-20)}` }),
    await card(left, 'weeklyBonusCard', { key: `weekly-bonus:${left._id}:u1:1` }), // days -22 to -16
    await card(done, 'weightLossCard', { key: `weight-loss:${done._id}:u1:${at(-20)}` }),
    // from before keys existed
    await card(done, 'stepGoalCard', { posted: daysFromToday(-20) }),
    await card(done, 'weightLossCard', { posted: daysFromToday(-19) }),
    await card(done, 'weeklyBonusCard', { cardData: { weekIndex: 1 } }),
  ];
  const stays = [
    await card(done, 'stepGoalCard', { key: `step-goal:${done._id}:u1:${at(-19)}` }),
    await card(done, 'weightLossCard', { key: `weight-loss:${done._id}:u1:${at(-19)}` }),
    await card(done, 'weeklyBonusCard', { key: `weekly-bonus:${done._id}:u1:0` }),
    await card(done, 'stepGoalCard', { posted: daysFromToday(-19) }),
    await card(done, 'weightLossCard', { posted: daysFromToday(-20) }),
    await card(done, 'stepGoalCard', { key: `step-goal:${done._id}:u2:${at(-20)}`, userId: 'u2' }),
    await card(done, 'welcomeCard', { key: `welcome:${done._id}:u1`, posted: daysFromToday(-20) }),
    await card(done, 'winnerCard', { key: `winner:${done._id}`, posted: daysFromToday(-20) }),
    await card(done, 'text', { posted: daysFromToday(-20), isBot: false }),
    await card(done, 'text', { posted: daysFromToday(-20), userId: undefined }),
  ];
  assert.equal((await preview()).body.cards, goes.length);
  await deleted();
  const ids = (list) => list.map((m) => String(m._id)).sort();
  assert.deepEqual(ids(await ChatMessage.find().lean()), ids(stays));
});

test('an older weight-loss card without a key goes with the newest weight before it was posted', async () => {
  await user();
  await seed(-26, { weight: 191, weightSource: 'manual' });
  await seed(-24, { weight: 190, weightSource: 'whoop' });
  await seed(-19, { weight: 189, weightSource: 'manual' });
  const c = await challenge({ from: -29, to: -15, officialResultAt: daysFromToday(-14) });
  const posted = (offset) => card(c, 'weightLossCard', { posted: daysFromToday(offset) });
  const stays = [await posted(-27), await posted(-24), await posted(-18)];
  for (const offset of [-23, -20, -19]) await posted(offset);
  assert.equal((await preview()).body.cards, 3);
  await deleted();
  assert.deepEqual((await ChatMessage.find().lean()).map((m) => String(m._id)).sort(), stays.map((m) => String(m._id)).sort());
});

test('a card the bot was still posting about someone who left is not saved', async () => {
  await user();
  const c = await challenge();
  const post = async () => (await realFetch(`${app.base}/api/chat/${c._id}/messages`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-bot-secret': process.env.BOT_PASSWORD },
    body: JSON.stringify({ sender: 'Bot', message: 'm', isBot: true, userId: 'u1', messageType: 'stepGoalCard', announcementKey: `step-goal:${c._id}:u1:${at(0)}` }),
  })).json();
  await leave(c);
  assert.equal((await post()).duplicate, true);
  assert.equal(await ChatMessage.countDocuments({ messageType: 'stepGoalCard' }), 0);
});

// --- syncing at the same time, and again later ----------------------------------------

// Holds a fake answer back until release() is called; `asked` resolves when it is requested.
function hold(path, answer) {
  let release;
  let onAsked;
  const asked = new Promise((r) => { onAsked = r; });
  const released = new Promise((r) => { release = r; });
  whoop[path] = async () => { onAsked(); await released; return answer(); };
  return { asked, release };
}

test('a sync that was running doesn\'t bring the data back', async () => {
  await user();
  const { asked, release } = hold('GET /developer/v2/activity/workout', () => json({ records: [] }));
  const sync = call('GET', '/api/user/userdata?googleId=u1');
  await asked;
  await deleted();
  release();
  const shown = await sync;
  assert.equal(shown.body.weight, null);
  assert.equal(await FitnessHistory.countDocuments(), 0);
  const u = await storedUser();
  assert.deepEqual([u.weight, u.profileWeightLbs, u.whoopRefreshToken, u.lastSync, u.steps], [undefined, undefined, undefined, undefined, 0]);
});

test('a sync from before the deletion doesn\'t write into a new connection either', async () => {
  const stale = await user();
  const { asked, release } = hold('GET /developer/v2/activity/workout', () => json({ records: [] }));
  const sync = health.syncHealthHistory(stale).catch((err) => err.code);
  await asked;
  await deleted();
  await User.updateOne({ googleId: 'u1' }, { $set: { dataSource: 'whoop', whoopRefreshToken: 'again', whoopConnectedAt: new Date() } });
  release();
  assert.equal(await sync, 'disconnected');
  assert.equal(await FitnessHistory.countDocuments(), 0);
});

for (const [source, connection, path] of [['whoop', { whoopTokenExpiry: 1 }, 'POST /oauth/oauth2/token'], ['google-health', { ...GOOGLE, googleHealthTokenExpiry: 1 }, 'POST /token']]) {
  test(`a ${source} token refresh that was running doesn't bring the tokens back`, async () => {
    await user({ dataSource: source, ...connection });
    const { asked, release } = hold(path, () => json({ access_token: 'late-access', refresh_token: 'late-refresh', expires_in: 3600 }));
    const sync = call('GET', '/api/user/userdata?googleId=u1');
    await asked;
    const deletion = del(source);
    while (source === 'whoop' ? (await storedUser()).whoopConnectedAt : (await storedUser()).googleHealthConnectedAt) await new Promise((r) => setTimeout(r, 10));
    release();
    assert.equal((await deletion).status, 200);
    await sync;
    const u = await storedUser();
    assert.deepEqual(Object.keys(u).filter((f) => /AccessToken|TokenExpiry/.test(f) && f.startsWith(source === 'whoop' ? 'whoop' : 'google')), []);
    assert.equal(await FitnessHistory.countDocuments(), 0);
  });
}

test('syncing and deleting at once leave either all of it or nothing', async () => {
  await user();
  await Promise.all([call('GET', '/api/user/userdata?googleId=u1'), del(), del()]);
  assert.equal(await FitnessHistory.countDocuments(), 0);
  assert.equal((await storedUser()).weight, undefined);
});

test('reconnecting imports the last 30 days again, also days that were finalized', async () => {
  await user();
  for (let i = 5; i < 30; i++) await seed(-i, { steps: 5000, stepsSource: 'whoop', finalized: true, ...(i === 10 && { weight: 188, weightSource: 'manual' }) });
  await deleted();
  assert.equal(await FitnessHistory.countDocuments({ finalized: true }), 0);

  await call('GET', '/api/auth/whoop/url');
  const state = (await storedUser()).whoopOAuthState;
  await call('GET', `/api/auth/whoop/callback?code=c&state=${state}`);
  for (let i = 0; i < 100 && (await FitnessHistory.countDocuments({ steps: 7000 })) < 30; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(await FitnessHistory.countDocuments({ steps: 7000, stepsSource: 'whoop' }), 30);
  assert.equal((await day(-10)).weight, 188);
});

test('nothing is deleted if part of it fails, and trying again works', async () => {
  await user();
  await seed(-20, { steps: 5000, weight: 190, stepsSource: 'whoop', weightSource: 'whoop' });
  const real = ChatMessage.deleteMany;
  ChatMessage.deleteMany = () => { throw new Error('boom'); };
  try {
    assert.equal((await del()).status, 500);
  } finally {
    ChatMessage.deleteMany = real;
  }
  assert.equal((await day(-20)).weight, 190);
  assert.ok((await storedUser()).whoopRefreshToken);
  assert.equal(calls.length, 0);
  await deleted();
  await deleted();
  assert.equal(await day(-20), null);
});
