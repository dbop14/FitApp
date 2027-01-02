const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { sign, startApp } = require('./helpers');
const { connectTestDb, resetTestDb, disconnectTestDb, daysFromToday, ymd } = require('./db');
const ghFixtures = require('./fixtures/google-health');
const User = require('../models/User');
const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const SourceLock = require('../models/SourceLock');
const FitnessHistory = require('../models/FitnessHistory');
const sourceLock = require('../services/health/sourceLock');
const v2Jobs = require('../services/scoring/v2Jobs');
const { freezeDueResults } = require('../services/scoring/freezeResult');
const { recountV2Challenge } = require('../services/scoring/recountV2');

let app;
const realFetch = global.fetch;
const googleCalls = [];

function mockGoogle() {
  googleCalls.length = 0;
  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (!u.includes('googleapis.com')) return realFetch(url, opts);
    googleCalls.push(u);
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (u.includes('dailyRollUp')) return json(200, { rollupDataPoints: [] });
    if (u.includes('/revoke')) return json(200, {});
    if (u.includes('/dataTypes/')) return json(200, { dataPoints: [] });
    return json(404, {});
  };
}

before(async () => {
  process.env.GOOGLE_HEALTH_ENABLED = 'true';
  process.env.WHOOP_ENABLED = 'true';
  process.env.WHOOP_CLIENT_ID = 'whoop-client';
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

const auth = (googleId) => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${sign(googleId)}` });

async function challenge(mode, { startOffset = -7, endOffset = 21, name = `${mode} challenge` } = {}) {
  return Challenge.create({
    name, scoringMode: mode, stepGoal: 10000, weighInDay: 'monday', participants: [], admin: 'admin',
    startDate: ymd(daysFromToday(startOffset)), endDate: ymd(daysFromToday(endOffset)),
  });
}
const join = (c, userId) => ChallengeParticipant.create({ challengeId: c._id.toString(), userId, startingWeight: 200 });

// --- locking on join -------------------------------------------------------------

test('joining a v2 challenge locks the current source; Classic challenges do not', async () => {
  await User.create({ googleId: 'u1', name: 'A', dataSource: 'google-health', oauthType: 'google', googleHealthRefreshToken: 'r' });
  const v2 = await join(await challenge('v2'), 'u1');
  assert.equal(v2.lockedSource, 'google-health');
  assert.equal(v2.scoringMode, 'v2');
  const classic = await join(await challenge('classic'), 'u1');
  assert.equal(classic.lockedSource, undefined);
  assert.equal(classic.scoringMode, undefined);
});

test('a v2 participant from before locking is locked on the next recount', async () => {
  await User.create({ googleId: 'u1', name: 'A', dataSource: 'whoop', whoopRefreshToken: 'r' });
  const c = await challenge('v2');
  await ChallengeParticipant.collection.insertOne({ challengeId: c._id.toString(), userId: 'u1', points: 0 });
  await recountV2Challenge(c);
  assert.equal((await ChallengeParticipant.findOne({ userId: 'u1' })).lockedSource, 'whoop');
});

test('only running or upcoming v2 challenges hold a lock', async () => {
  await User.create({ googleId: 'u1', name: 'A', dataSource: 'google-fit' });
  await join(await challenge('v2', { startOffset: -40, endOffset: -10, name: 'over' }), 'u1');
  await join(await challenge('v2', { startOffset: 5, endOffset: 30, name: 'upcoming' }), 'u1');
  const locks = await sourceLock.getActiveLocks('u1');
  assert.deepEqual(locks.map((l) => l.challengeName), ['upcoming']);
});

// --- switching -------------------------------------------------------------------

test('a legacy source may move once to any current source, and then stays there', async (t) => {
  process.env.OURA_ENABLED = 'true';
  t.after(() => { delete process.env.OURA_ENABLED; });
  const put = (dataSource) => fetch(`${app.base}/api/user/datasource`, { method: 'PUT', headers: auth('u1'), body: JSON.stringify({ googleId: 'u1', dataSource }) });

  for (const legacy of ['google-fit', 'fitbit']) {
    for (const [to, other, label] of [
      ['google-health', 'whoop', /locked to Google Health/], ['google-health', 'oura', /locked to Google Health/],
      ['whoop', 'google-health', /locked to WHOOP/], ['whoop', 'oura', /locked to WHOOP/],
      ['oura', 'google-health', /locked to Oura/], ['oura', 'whoop', /locked to Oura/],
    ]) {
      await resetTestDb();
      await User.create({ googleId: 'u1', name: 'A', dataSource: legacy, googleHealthRefreshToken: 'r', whoopRefreshToken: 'w', ouraRefreshToken: 'o' });
      await join(await challenge('v2'), 'u1');
      assert.equal((await put(to)).status, 200, `${legacy} may move to ${to}`);
      assert.equal((await ChallengeParticipant.findOne({ userId: 'u1' })).lockedSource, to, 'lock moved');

      const second = await put(other);
      assert.equal(second.status, 409, `then not to ${other}`);
      const body = await second.json();
      assert.equal(body.locked, true);
      assert.match(body.error, label);
      assert.equal((await put(legacy)).status, 400, 'nor back: it is no longer selectable');
      assert.equal((await User.findOne({ googleId: 'u1' })).dataSource, to);
    }
  }
});

test('PUT /datasource only changes the signed-in user', async () => {
  await User.create({ googleId: 'u1', name: 'A', dataSource: 'google-fit' });
  const res = await fetch(`${app.base}/api/user/datasource`, { method: 'PUT', headers: auth('someone-else'), body: JSON.stringify({ googleId: 'u1', dataSource: 'google-fit' }) });
  assert.equal(res.status, 403);
});

test('connect URLs refuse a source the user is not locked to', async () => {
  await User.create({ googleId: 'u1', name: 'A', dataSource: 'google-health', oauthType: 'google', googleHealthRefreshToken: 'r' });
  await join(await challenge('v2'), 'u1');
  const res = await fetch(`${app.base}/api/auth/whoop/url`, { headers: auth('u1') });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).locked, true);
  assert.equal((await User.findOne({ googleId: 'u1' })).whoopOAuthState, undefined, 'no consent started');
});

test('disconnecting the locked source needs confirmation and then stays on it, disconnected', async () => {
  mockGoogle();
  await User.create({ googleId: 'u1', name: 'A', dataSource: 'google-health', oauthType: 'google', googleHealthRefreshToken: 'r', googleHealthAccessToken: 'a', googleHealthTokenExpiry: Date.now() + 3600e3, accessToken: 'google-fit-token' });
  await join(await challenge('v2'), 'u1');
  const disconnect = (body) => fetch(`${app.base}/api/auth/google-health/disconnect`, { method: 'POST', headers: auth('u1'), body: JSON.stringify(body) });

  const refused = await disconnect({});
  assert.equal(refused.status, 409);
  assert.equal((await User.findOne({ googleId: 'u1' })).googleHealthRefreshToken, 'r');

  assert.equal((await disconnect({ confirm: true })).status, 200);
  const u = await User.findOne({ googleId: 'u1' });
  assert.equal(u.dataSource, 'google-health');
  assert.equal(u.googleHealthRefreshToken, undefined);

  googleCalls.length = 0;
  const data = await (await fetch(`${app.base}/api/user/userdata?googleId=u1`, { headers: auth('u1') })).json();
  assert.equal(data.needsReconnect, true);
  assert.equal(data.dataSource, 'google-health');
  assert.ok(!googleCalls.some((c) => c.includes('fitness/v1')), 'did not fall back to Google Fit');

  const ds = await (await fetch(`${app.base}/api/user/datasource?googleId=u1`, { headers: auth('u1') })).json();
  assert.equal(ds.sourceLocks[0].lockedSource, 'google-health');
});

// --- until the result is official --------------------------------------------------

test('the lock lasts until 48 hours after the last day, also across clock changes', async () => {
  await User.create({ googleId: 'u1', name: 'A', dataSource: 'google-health', oauthType: 'google' });
  const c = await challenge('v2', { name: 'Late data' });
  await join(c, 'u1');
  const locked = async (endDate, instant) => {
    await Challenge.updateOne({ _id: c._id }, { endDate });
    return !(await sourceLock.checkSwitch('u1', 'whoop', new Date(instant))).ok;
  };
  // Eastern time. An ordinary week, then the ends of daylight time and of standard time.
  for (const [endDate, lastLocked, official] of [
    ['2026-06-10', '2026-06-13T03:59:59Z', '2026-06-13T04:00:00Z'],
    ['2026-10-31', '2026-11-03T04:59:59Z', '2026-11-03T05:00:00Z'],
    ['2027-03-13', '2027-03-16T03:59:59Z', '2027-03-16T04:00:00Z'],
    ['2026-06-10T23:59', '2026-06-13T03:59:59Z', '2026-06-13T04:00:00Z'],
  ]) {
    assert.equal(await locked(endDate, lastLocked), true, `${endDate}: still locked`);
    assert.equal(await locked(endDate, official), false, `${endDate}: official`);
  }
  await Challenge.updateOne({ _id: c._id }, { endDate: '2026-06-10' });
  assert.match((await sourceLock.checkSwitch('u1', 'whoop', new Date('2026-06-12T12:00:00Z'))).message, /until the result of "Late data" is official/);
});

// --- leaving and rejoining ----------------------------------------------------------

const leave = (c, userId) => fetch(`${app.base}/api/leaderboard/${c._id}/participants/${userId}`, { method: 'DELETE', headers: auth(userId) });
const rejoin = (c, userId) => fetch(`${app.base}/api/leaderboard/${c._id}/participants`, { method: 'POST', headers: auth(userId), body: JSON.stringify({ challengeCode: 'CODE' }) });
const switchTo = (userId, dataSource) => fetch(`${app.base}/api/user/datasource`, { method: 'PUT', headers: auth(userId), body: JSON.stringify({ googleId: userId, dataSource }) });
async function joinedChallenge(user, mode = 'v2') {
  await User.create({ googleId: 'u1', name: 'A', email: 'u1@example.com', googleHealthRefreshToken: 'r', whoopRefreshToken: 'w', oauthType: 'google', ...user });
  const c = await challenge(mode);
  await Challenge.updateOne({ _id: c._id }, { challengeCode: 'CODE' });
  assert.equal((await rejoin(c, 'u1')).status, 201);
  return c;
}
const lockOf = async () => (await ChallengeParticipant.findOne({ userId: 'u1' })).lockedSource;

test('leaving keeps the lock, so switching source and rejoining does not work', async () => {
  const c = await joinedChallenge({ dataSource: 'google-health' });
  assert.equal((await leave(c, 'u1')).status, 200);
  assert.equal((await switchTo('u1', 'whoop')).status, 409);
  await User.updateOne({ googleId: 'u1' }, { dataSource: 'whoop' }); // even if the source changed some other way
  assert.equal((await rejoin(c, 'u1')).status, 201);
  assert.equal(await lockOf(), 'google-health');
  assert.equal((await sourceLock.getActiveLocks('u1')).length, 1);
});

test('someone who left has a lock but is no longer a Participant', async () => {
  const c = await joinedChallenge({ dataSource: 'google-health' });
  await User.create({ googleId: 'u2', name: 'B', dataSource: 'google-health' });
  await join(c, 'u2');
  await leave(c, 'u1');
  assert.equal(await SourceLock.countDocuments({ userId: 'u1', lockedSource: 'google-health' }), 1);

  const get = (path, as) => fetch(app.base + path, { headers: auth(as) });
  assert.equal((await get(`/api/challenge/${c._id}`, 'u1')).status, 403);
  assert.equal((await get(`/api/leaderboard/${c._id}`, 'u1')).status, 403);
  assert.deepEqual(await (await get('/api/user-challenges/u1', 'u1')).json(), []);
  assert.deepEqual((await (await get(`/api/leaderboard/${c._id}`, 'u2')).json()).map((r) => r.userId), ['u2']);
  assert.deepEqual((await recountV2Challenge(await Challenge.findById(c._id))).map((r) => r.participant.userId), ['u2']);
  assert.equal(await ChallengeParticipant.countDocuments({ userId: 'u1' }), 0);
});

test('the one-time move is used once, however often they leave and rejoin', async () => {
  const c = await joinedChallenge({ dataSource: 'google-fit' });
  await leave(c, 'u1');
  assert.equal((await switchTo('u1', 'google-health')).status, 200, 'the move works while away');
  await rejoin(c, 'u1');
  assert.equal(await lockOf(), 'google-health');
  assert.equal((await switchTo('u1', 'whoop')).status, 409);
  await leave(c, 'u1');
  await rejoin(c, 'u1');
  assert.equal(await lockOf(), 'google-health');
  assert.equal((await switchTo('u1', 'whoop')).status, 409);
});

test('a move to WHOOP is also used once, with leaving and rejoining in between', async () => {
  const c = await joinedChallenge({ dataSource: 'fitbit' });
  await leave(c, 'u1');
  await rejoin(c, 'u1');
  assert.equal(await lockOf(), 'fitbit');
  assert.equal((await switchTo('u1', 'whoop')).status, 200);
  await leave(c, 'u1');
  assert.equal((await switchTo('u1', 'google-health')).status, 409, 'while away');
  await rejoin(c, 'u1');
  assert.equal(await lockOf(), 'whoop');
  assert.equal((await switchTo('u1', 'google-health')).status, 409, 'after rejoining');
});

test('the move applies to every Challenge at once, including one they left', async () => {
  const a = await joinedChallenge({ dataSource: 'google-fit' });
  const b = await challenge('v2', { name: 'B' });
  const left = await challenge('v2', { name: 'Left' });
  await join(b, 'u1');
  await join(left, 'u1');
  await leave(left, 'u1');
  assert.equal((await switchTo('u1', 'whoop')).status, 200);
  await join(await challenge('v2', { name: 'Joined later' }), 'u1');
  const locks = await sourceLock.getActiveLocks('u1');
  assert.deepEqual(locks.map((l) => l.lockedSource), ['whoop', 'whoop', 'whoop', 'whoop']);
  assert.equal((await switchTo('u1', 'google-health')).status, 409);

  // One Challenge that already moved holds the others to the same source.
  await ChallengeParticipant.updateOne({ challengeId: a._id.toString() }, { lockedSource: 'google-health' });
  await ChallengeParticipant.updateOne({ challengeId: b._id.toString() }, { lockedSource: 'google-fit' });
  await ChallengeParticipant.deleteMany({ challengeId: { $nin: [a._id.toString(), b._id.toString()] } });
  await SourceLock.deleteMany({});
  assert.equal((await sourceLock.checkSwitch('u1', 'whoop')).ok, false);
  assert.equal((await sourceLock.checkSwitch('u1', 'google-health')).ok, true);
});

test('the move locks past days that have steps, from the start of the Challenge', async () => {
  const c = await joinedChallenge({ dataSource: 'google-fit' });
  await Challenge.updateOne({ _id: c._id }, { startDate: ymd(daysFromToday(-7)) });
  for (const [offset, steps, source] of [[-9, 7000, 'google-fit'], [-5, 0, 'google-fit'], [-3, 9000, 'manual'], [-1, 8000, 'google-fit'], [0, 3000, 'google-fit']]) {
    await FitnessHistory.create({ userId: 'u1', date: daysFromToday(offset), steps, source });
  }
  assert.equal((await switchTo('u1', 'whoop')).status, 200);
  const locked = await FitnessHistory.find({ userId: 'u1', finalized: true }).sort({ date: 1 });
  assert.deepEqual(locked.map((r) => r.steps), [9000, 8000]);
});

test('a move made after rejoining replaces the kept lock', async () => {
  const c = await joinedChallenge({ dataSource: 'none' });
  await leave(c, 'u1');
  await rejoin(c, 'u1');
  assert.equal(await lockOf(), 'none');
  assert.equal((await switchTo('u1', 'whoop')).status, 200);
  assert.equal(await lockOf(), 'whoop');
  await leave(c, 'u1');
  assert.equal((await switchTo('u1', 'google-health')).status, 409);
  await rejoin(c, 'u1');
  assert.equal(await lockOf(), 'whoop');
});

test('deleting the Challenge removes kept locks; Classic never keeps one', async () => {
  const c = await joinedChallenge({ dataSource: 'google-health' });
  await leave(c, 'u1');
  const res = await fetch(`${app.base}/api/challenge/${c._id}`, { method: 'PUT', headers: auth('admin'), body: JSON.stringify({ _delete: true }) });
  assert.equal(res.status, 200);
  assert.equal(await SourceLock.countDocuments({}), 0);
  assert.equal((await switchTo('u1', 'whoop')).status, 200);

  await User.deleteMany({});
  await leave(await joinedChallenge({ dataSource: 'google-health' }, 'classic'), 'u1');
  assert.equal(await SourceLock.countDocuments({}), 0);
});

test('switching the Scoring Mode before the start drops kept locks', async () => {
  const c = await joinedChallenge({ dataSource: 'google-health' });
  await Challenge.updateOne({ _id: c._id }, { startDate: ymd(daysFromToday(3)) });
  const setMode = (scoringMode) => fetch(`${app.base}/api/challenge/${c._id}`, { method: 'PUT', headers: auth('admin'), body: JSON.stringify({ scoringMode }) });
  await leave(c, 'u1');
  assert.equal(await SourceLock.countDocuments({}), 1);
  assert.equal((await setMode('classic')).status, 200);
  assert.equal(await SourceLock.countDocuments({}), 0);
  assert.equal((await switchTo('u1', 'whoop')).status, 200, 'no lock in Classic');
  assert.equal((await setMode('v2')).status, 200);
  await rejoin(c, 'u1');
  assert.equal(await lockOf(), 'whoop', 'not the source from before the switch');
});

test('someone who left is not in the freeze, the standings or the Winners', async () => {
  const c = await joinedChallenge({ dataSource: 'google-health' });
  await User.create({ googleId: 'u2', name: 'B', dataSource: 'google-health' });
  await join(c, 'u2');
  await FitnessHistory.create({ userId: 'u1', date: daysFromToday(-5), steps: 12000, source: 'google-health' });
  await FitnessHistory.create({ userId: 'u2', date: daysFromToday(-5), steps: 5000, source: 'google-health' });
  await leave(c, 'u1');
  await Challenge.updateOne({ _id: c._id }, { endDate: ymd(daysFromToday(-3)), autoFreeze: true });
  await freezeDueResults();
  const s = await (await fetch(`${app.base}/api/leaderboard/${c._id}/standings`, { headers: auth('u2') })).json();
  assert.equal(s.official, true);
  assert.deepEqual(s.standings.map((r) => [r.userId, r.points]), [['u2', 5]]);
  assert.deepEqual(s.winners, ['u2']);
  assert.equal(await ChallengeParticipant.countDocuments({ userId: 'u1' }), 0);
  assert.equal((await switchTo('u1', 'whoop')).status, 200, 'the kept lock ended with the result');
});

// --- jobs ------------------------------------------------------------------------

test('morning backfill pulls 3 days for v2 participants only, then finalizes and recounts', async () => {
  mockGoogle();
  await User.create({ googleId: 'gh', name: 'G', dataSource: 'google-health', oauthType: 'google', googleHealthRefreshToken: 'r', googleHealthAccessToken: 'a', googleHealthTokenExpiry: Date.now() + 3600e3 });
  await User.create({ googleId: 'gf', name: 'F', dataSource: 'google-fit', accessToken: 'x' });
  await User.create({ googleId: 'classic-only', name: 'C', dataSource: 'google-fit', accessToken: 'x' });
  const v2 = await challenge('v2');
  await join(v2, 'gh');
  await join(v2, 'gf');
  await join(await challenge('classic'), 'classic-only');
  await FitnessHistory.create({ userId: 'gf', date: daysFromToday(-5), steps: 8000, source: 'google-fit' });

  const googleFitSyncs = [];
  const r = await v2Jobs.morningBackfill({ deps: { syncGoogleFit: async (user, days) => googleFitSyncs.push([user.googleId, days]) } });

  assert.equal(r.challenges, 1);
  assert.equal(r.users, 2);
  assert.equal(r.synced, 2);
  assert.deepEqual(googleFitSyncs, [['gf', 3]]);
  const rollup = googleCalls.find((c) => c.includes('dailyRollUp'));
  assert.ok(rollup, 'Google Health user synced');
  assert.equal((await FitnessHistory.findOne({ userId: 'gf', date: daysFromToday(-5) })).finalized, true);
  assert.equal((await ChallengeParticipant.findOne({ userId: 'gf' })).totalPoints, 8);
});

test('finalize pass locks days 48h+ after they end, and only for running v2 challenges', async () => {
  await User.create({ googleId: 'u1', name: 'A', dataSource: 'google-fit' });
  await join(await challenge('v2'), 'u1');
  await FitnessHistory.create({ userId: 'u1', date: daysFromToday(-3), steps: 5000, source: 'google-fit' });
  await FitnessHistory.create({ userId: 'u1', date: daysFromToday(-2), steps: 5000, source: 'google-fit' });
  const r = await v2Jobs.finalizePass();
  assert.equal(r.finalized, 1);
  assert.equal((await FitnessHistory.findOne({ userId: 'u1', date: daysFromToday(-3) })).finalized, true);
  assert.notEqual((await FitnessHistory.findOne({ userId: 'u1', date: daysFromToday(-2) })).finalized, true);
});

// --- Google Fit and Fitbit retired as choices ---------------------------------------

test('Google Fit and Fitbit can no longer be chosen; Google Health and WHOOP can', async () => {
  await User.create({ googleId: 'u1', name: 'A', dataSource: 'none', googleHealthRefreshToken: 'r', whoopRefreshToken: 'w', accessToken: 'gf' });
  const put = (dataSource) => fetch(`${app.base}/api/user/datasource`, { method: 'PUT', headers: auth('u1'), body: JSON.stringify({ googleId: 'u1', dataSource }) });
  const gf = await put('google-fit');
  assert.equal(gf.status, 400);
  assert.match((await gf.json()).error, /Google Fit is no longer available/);
  assert.equal((await put('fitbit')).status, 400);
  assert.equal((await put('whoop')).status, 200);
});

test('a user with no source may connect either new source once when locked', async () => {
  await User.create({ googleId: 'u1', name: 'A', dataSource: 'none' });
  await join(await challenge('v2'), 'u1');
  assert.equal((await ChallengeParticipant.findOne({ userId: 'u1' })).lockedSource, 'none');
  assert.equal((await sourceLock.checkSwitch('u1', 'whoop')).ok, true);
  assert.equal((await sourceLock.checkSwitch('u1', 'google-health')).ok, true);
  await sourceLock.moveLocks('u1', 'whoop');
  assert.equal((await sourceLock.checkSwitch('u1', 'google-health')).ok, false, 'then locked to WHOOP');
});

test('no-source users: no browser steps, no Google Fit fallback, prompted to connect', async () => {
  mockGoogle();
  await User.create({ googleId: 'u1', name: 'A', dataSource: 'none', accessToken: 'stale' });
  const post = await fetch(`${app.base}/api/user/userdata`, { method: 'POST', headers: auth('u1'), body: JSON.stringify({ googleId: 'u1', steps: 5000 }) });
  assert.equal(post.status, 409);
  const data = await (await fetch(`${app.base}/api/user/userdata?googleId=u1`, { headers: auth('u1') })).json();
  assert.equal(data.dataSource, 'none');
  assert.equal(data.needsReconnect, true);
  assert.equal(googleCalls.length, 0, 'no Google Fit calls');
  const ds = await (await fetch(`${app.base}/api/user/datasource?googleId=u1`, { headers: auth('u1') })).json();
  assert.equal(ds.shouldSwitchSource, true);
});

test('existing Google Fit users keep browser-pushed steps and are told to switch', async () => {
  await User.create({ googleId: 'u1', name: 'A', dataSource: 'google-fit' });
  const ds = await (await fetch(`${app.base}/api/user/datasource?googleId=u1`, { headers: auth('u1') })).json();
  assert.equal(ds.shouldSwitchSource, true);
  assert.equal(ds.needsReconnect, false);
  const post = await fetch(`${app.base}/api/user/userdata`, { method: 'POST', headers: auth('u1'), body: JSON.stringify({ googleId: 'u1', steps: 5000 }) });
  assert.notEqual(post.status, 409);
});

test('sign-in asks only for name, email and picture; Fitbit connect is gone', async () => {
  const signIn = await fetch(`${app.base}/api/auth/google`, { redirect: 'manual' });
  assert.equal(signIn.status, 302);
  const scope = new URL(signIn.headers.get('location')).searchParams.get('scope');
  assert.deepEqual(scope.split(' ').sort(), ['email', 'openid', 'profile']);
  const fitbit = await fetch(`${app.base}/api/auth/fitbit?googleId=u1`, { redirect: 'manual' });
  assert.equal(fitbit.status, 302);
  assert.match(fitbit.headers.get('location'), /data-source-settings\?error=Fitbit/);
});

// --- max heart rate ----------------------------------------------------------------

test('a max heart rate can be set once during a v2 challenge, then not changed until its result', async () => {
  await User.create({ googleId: 'u1', name: 'A', dataSource: 'google-health', oauthType: 'google', googleHealthRefreshToken: 'r' });
  const put = async (maxHeartRate) => (await fetch(`${app.base}/api/user/max-heart-rate`, { method: 'PUT', headers: auth('u1'), body: JSON.stringify({ maxHeartRate }) })).status;
  const lockedBy = async () => (await (await fetch(`${app.base}/api/user/datasource?googleId=u1`, { headers: auth('u1') })).json()).maxHeartRateLockedBy;
  await join(await challenge('classic'), 'u1');
  await join(await challenge('v2', { startOffset: 3 }), 'u1');
  assert.deepEqual([await put(180), await put(175), await put(null)], [200, 200, 200], 'Classic and upcoming challenges don\'t fix it');

  const running = await challenge('v2', { startOffset: 0, name: 'Running' });
  const part = await join(running, 'u1');
  assert.equal(await lockedBy(), null, 'nothing set yet');
  assert.deepEqual([await put(170), await put(170), await put(150), await put(null)], [200, 200, 409, 409]);
  assert.equal((await User.findOne({ googleId: 'u1' })).maxHeartRate, 170);
  assert.equal(await lockedBy(), 'Running');

  await sourceLock.keepLockAfterLeaving(part);
  await ChallengeParticipant.deleteOne({ _id: part._id });
  assert.equal(await put(150), 409, 'leaving doesn\'t end it');

  await Challenge.updateOne({ _id: running._id }, { $set: { startDate: ymd(daysFromToday(-20)), endDate: ymd(daysFromToday(-5)) } });
  assert.deepEqual([await lockedBy(), await put(150)], [null, 200]);
});
