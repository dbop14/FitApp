// Oura as a Data Source (#47, #48): switch, consent, connecting, steps, weight, tokens, errors, Source Lock.
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { sign, startApp } = require('./helpers');
const { syncsDone, connectTestDb, resetTestDb, disconnectTestDb } = require('./db');
const { fakeOura, restoreFetch, json } = require('./fakeOura');
const User = require('../models/User');
const FitnessHistory = require('../models/FitnessHistory');
const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const health = require('../services/health');

let app;
let oura;
before(async () => {
  process.env.OURA_CLIENT_ID = 'oura-client';
  process.env.OURA_CLIENT_SECRET = 'oura-secret';
  process.env.GOOGLE_REDIRECT_URI = 'https://fitappdevbackend.herringm.com/api/auth/google/callback';
  await connectTestDb();
  app = await startApp();
});
after(async () => {
  restoreFetch();
  await app.close();
  await disconnectTestDb();
});
beforeEach(async () => {
  await resetTestDb();
  process.env.OURA_ENABLED = 'true';
  oura = fakeOura();
});
afterEach(async () => {
  await syncsDone();
  assert.deepEqual(oura.problems, [], 'every request had the User-Agent and a known path');
});

const call = async (method, path, body, userId = 'u1') => {
  const res = await fetch(app.base + path, {
    method, redirect: 'manual',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sign(userId)}` },
    ...(body && { body: JSON.stringify(body) }),
  });
  return { status: res.status, location: res.headers.get('location'), body: await res.json().catch(() => null) };
};
const start = (body = { agreed: true }) => call('POST', '/api/auth/oura/url', body);
const datasource = async () => (await call('GET', '/api/user/datasource?googleId=u1')).body;
const stored = () => User.findOne({ googleId: 'u1' });
const user = (fields) => User.create({ googleId: 'u1', name: 'A', dataSource: 'none', ...fields });

// --- switch and consent ----------------------------------------------------------

test('while switched off, Oura is reported as off and its routes refuse', async () => {
  process.env.OURA_ENABLED = 'false';
  await user({ ouraRefreshToken: 'ou-refresh' });
  assert.equal((await datasource()).ouraEnabled, false);
  assert.equal((await start()).status, 404);
  assert.match((await call('GET', '/api/auth/oura/callback?code=good-code&state=x')).location, /oura=error&reason=disabled$/);
  assert.equal((await call('PUT', '/api/user/datasource', { googleId: 'u1', dataSource: 'oura' })).status, 400);
  assert.doesNotMatch((await call('PUT', '/api/user/datasource', { googleId: 'u1', dataSource: 'fitbit' })).body.error, /Oura/);
  assert.equal((await stored()).dataSource, 'none');
});

test('anyone can ask whether Oura is switched on, without signing in, and learns nothing else', async () => {
  for (const [setting, enabled] of [['true', true], ['false', false], ['', false]]) {
    process.env.OURA_ENABLED = setting;
    const res = await fetch(`${app.base}/api/auth/oura/enabled`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { enabled });
  }
});

test('no connection starts without agreement', async () => {
  await user();
  for (const body of [{}, { agreed: false }, { agreed: 'true' }]) assert.equal((await start(body)).status, 400);
  assert.equal((await stored()).ouraConsentAt, undefined);
  assert.equal((await fetch(`${app.base}/api/auth/oura/url`, { method: 'POST' })).status, 401);
});

test('agreeing saves the date and gives Oura\'s page, asking for exactly the four permissions', async () => {
  await user();
  const before = Date.now();
  const { status, body } = await start();
  assert.equal(status, 200);
  const url = new URL(body.url);
  assert.equal(url.origin + url.pathname, 'https://cloud.ouraring.com/oauth/authorize');
  assert.equal(url.searchParams.get('scope'), 'personal daily workout heartrate');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('client_id'), 'oura-client');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://fitappdevbackend.herringm.com/api/auth/oura/callback');
  assert.ok(url.searchParams.get('state').length >= 32);
  const { ouraConsentAt } = await stored();
  assert.ok(ouraConsentAt >= before && ouraConsentAt <= Date.now());
});

// --- connecting ------------------------------------------------------------------

async function connect({ code = 'good-code', ...params } = {}) {
  const { body } = await start();
  const state = new URL(body.url).searchParams.get('state');
  const { location } = await call('GET', `/api/auth/oura/callback?${new URLSearchParams({ state, ...(code && { code }), ...params })}`);
  const url = new URL(location);
  assert.equal(url.pathname, '/data-source-settings');
  return { ...Object.fromEntries(url.searchParams), state };
}
const today = () => health.todayYmd();
const daysAgo = (n) => new Date(Date.parse(`${today()}T12:00:00Z`) - n * 86400000).toISOString().slice(0, 10);
const history = async () => Object.fromEntries((await FitnessHistory.find({ userId: 'u1' }).lean()).map((r) => [health.todayYmd(r.date), r]));
const OLD = { dataSource: 'google-health', googleHealthRefreshToken: 'gh' };
async function assertUnchanged() {
  await syncsDone();
  const u = await stored();
  assert.equal(u.dataSource, 'google-health');
  assert.equal(u.ouraRefreshToken, undefined);
  assert.equal(u.ouraConnectedAt, undefined);
  assert.equal(await FitnessHistory.countDocuments(), 0);
}

test('connecting makes Oura the active source and imports the last 30 days', async () => {
  for (let i = 0; i <= 31; i++) oura.days[daysAgo(i)] = 5000 + i;
  await user({ dataSource: 'fitbit', fitbitAccessToken: 'old', fitbitRefreshToken: 'old' });
  const result = await connect();
  assert.deepEqual([result.oura, result.reason], ['connected', undefined]);
  const u = await stored();
  assert.equal(u.dataSource, 'oura');
  assert.equal(u.fitbitRefreshToken, undefined);
  const d = await datasource();
  assert.deepEqual([d.ouraEnabled, d.ouraConnected, d.needsReconnect, d.ouraMembershipLapsed], [true, true, false, false]);
  assert.ok(d.ouraConnectedAt);

  await syncsDone();
  const days = await history();
  assert.equal(Object.keys(days).length, 30);
  assert.deepEqual([days[today()].steps, days[daysAgo(29)].steps], [5000, 5029]);
  assert.equal(days[today()].stepsSource, 'oura');
});

test('Oura\'s tokens are encrypted in the database', async () => {
  await user();
  await connect();
  const row = await User.collection.findOne({ googleId: 'u1' });
  assert.match(row.ouraAccessToken, /^enc:v1:/);
  assert.match(row.ouraRefreshToken, /^enc:v1:/);
  assert.equal((await stored()).ouraRefreshToken, 'ou-refresh-1');
});

test('the redirect works once, not after it expired, and not with a made-up state', async () => {
  await user(OLD);
  const { state } = await connect({ code: 'wrong-code' });
  assert.match((await call('GET', `/api/auth/oura/callback?code=good-code&state=${state}`)).location, /reason=expired/);
  for (const query of ['', '?code=good-code', '?code=good-code&state=made-up', '?code=good-code&state[$ne]=x']) {
    assert.match((await call('GET', `/api/auth/oura/callback${query}`)).location, /reason=expired/);
  }
  const fresh = new URL((await start()).body.url).searchParams.get('state');
  await User.updateOne({ googleId: 'u1' }, { $set: { ouraOAuthStateExpiry: new Date(Date.now() - 1000) } });
  assert.match((await call('GET', `/api/auth/oura/callback?code=good-code&state=${fresh}`)).location, /reason=expired/);
  await assertUnchanged();
});

test('declining at Oura, a refused code and an outage each say so and change nothing', async () => {
  await user(OLD);
  assert.equal((await connect({ code: '', error: 'access_denied' })).reason, 'access_denied');
  assert.equal((await connect({ code: 'wrong-code' })).reason, 'exchange');
  oura.answers.token = () => json(503, {});
  assert.equal((await connect()).reason, 'temporary');
  oura.answers.token = () => { throw new TypeError('fetch failed'); };
  assert.equal((await connect()).reason, 'temporary');
  await assertUnchanged();
});

const refused = (detail) => () => json(403, { detail });
const READS = { daily: 'daily_activity', workout: 'workout', heartrate: 'heartrate' };

for (const [scope, read] of Object.entries(READS)) {
  test(`a missing ${scope} permission is named and changes nothing`, async () => {
    await user(OLD);
    oura.answers[read] = refused(`Missing scopes: ${scope}`);
    const result = await connect();
    assert.deepEqual([result.reason, result.missing], ['scopes', scope]);
    await assertUnchanged();
  });
}

test('a missing personal permission shows as an answer with only an id', async () => {
  await user(OLD);
  oura.personal = { id: 'made-up' };
  const result = await connect();
  assert.deepEqual([result.reason, result.missing], ['scopes', 'personal']);
  await assertUnchanged();
});

test('an empty Oura profile is not a missing permission', async () => {
  await user();
  oura.personal = { id: 'made-up', age: null, weight: null, height: null, biological_sex: null };
  assert.equal((await connect()).oura, 'connected');
});

test('several missing permissions are all named', async () => {
  await user(OLD);
  oura.personal = { id: 'made-up' };
  oura.answers.workout = refused(['workout scope is required']);
  const result = await connect();
  assert.deepEqual([result.reason, result.missing], ['scopes', 'personal,workout']);
});

test('a lapsed Membership is told apart where Oura\'s answer allows it', async () => {
  await user(OLD);
  for (const read of Object.values(READS)) oura.answers[read] = refused('The user\'s Oura subscription has expired');
  assert.equal((await connect()).reason, 'membership');
  oura.codes.add('good-code');
  // Reading the id needs no permission, so a refusal there can only be the Membership.
  for (const read of ['personal_info', ...Object.values(READS)]) oura.answers[read] = refused('Forbidden');
  assert.equal((await connect()).reason, 'membership');
  await assertUnchanged();
});

test('a refusal that could be either says which data was refused, not why', async () => {
  await user(OLD);
  oura.answers.heartrate = refused('Requires additional permissions or the user\'s Oura subscription has expired');
  let result = await connect();
  assert.deepEqual([result.reason, result.missing], ['refused', 'heartrate']);
  oura.codes.add('good-code');
  oura.answers.heartrate = refused('Forbidden');
  result = await connect();
  assert.deepEqual([result.reason, result.missing], ['refused', 'heartrate']);
  await assertUnchanged();
});

test('a temporary failure is never reported as a declined permission', async () => {
  await user(OLD);
  for (const answer of [() => json(429, {}), () => json(500, { detail: 'scope service down' }), () => new Response('<html>', { status: 502 }), () => new Response('not json', { status: 200 }), () => { throw new TypeError('fetch failed'); }]) {
    for (const read of ['personal_info', 'heartrate']) {
      oura.codes.add('good-code');
      oura.answers = { [read]: answer };
      const result = await connect();
      assert.deepEqual([result.reason, result.missing], ['temporary', undefined], read);
    }
  }
  await assertUnchanged();
});

test('a failed reconnect leaves a working Oura connection alone', async () => {
  await user({ dataSource: 'oura', ouraAccessToken: 'ou-access', ouraRefreshToken: 'ou-refresh', ouraTokenExpiry: Date.now() + 3600e3 });
  oura.answers.workout = refused('Missing scopes: workout');
  assert.equal((await connect()).reason, 'scopes');
  const u = await stored();
  assert.deepEqual([u.dataSource, u.ouraAccessToken, u.ouraRefreshToken], ['oura', 'ou-access', 'ou-refresh']);
});

test('nothing Oura says about the person is stored except their steps, workout totals and weight', async () => {
  await user();
  oura.personal = { id: 'person-id', age: 94310, weight: 81.5, height: 9.8213, biological_sex: 'x-sex', email: 'someone@example.com' };
  await connect();
  await syncsDone();
  assert.equal((await stored()).weight, 179.7);
  const row = JSON.stringify([await User.collection.findOne({ googleId: 'u1' }), await FitnessHistory.collection.find().toArray()]);
  for (const value of ['person-id', '94310', '9.8213', 'x-sex', 'someone@']) assert.ok(!row.includes(`"${value}`) && !row.includes(`:${value}`), value);
  assert.ok(!oura.calls.some((c) => /sleep|readiness/.test(c.name)));
});

// --- syncing ---------------------------------------------------------------------

const connected = (fields) => user({
  dataSource: 'oura', ouraAccessToken: 'ou-access', ouraRefreshToken: 'ou-refresh', ouraTokenExpiry: Date.now() + 3600e3, ouraConnectedAt: new Date('2026-11-01'), ...fields,
});
const expired = (fields) => connected({ ouraTokenExpiry: Date.now() - 1000, ...fields });
const at = (ymd, time = '20:00') => new Date(`${ymd}T${time}:00Z`);
const userdata = async () => (await call('GET', '/api/user/userdata?googleId=u1')).body;

test('a day Oura doesn\'t return is missing, a day with 0 steps is 0, and the last day is included', async () => {
  oura = fakeOura({ days: { '2026-11-06': 1, '2026-11-07': 9000, '2026-11-09': 0, '2026-11-10': 4100, '2026-11-11': 1 }, pageSize: 2 });
  await health.syncHealthHistory(await connected(), { days: 4, now: at('2026-11-10') });
  const days = await history();
  assert.deepEqual(Object.entries(days).map(([d, r]) => [d, r.steps]).sort(), [['2026-11-07', 9000], ['2026-11-08', null], ['2026-11-09', 0], ['2026-11-10', 4100]]);
  assert.equal(days['2026-11-08'].stepsSource, undefined);
  assert.equal(oura.of('daily_activity').length, 2, 'followed next_token');
  assert.ok(oura.calls.every((c) => ['daily_activity', 'personal_info', 'workout'].includes(c.name)), 'reads nothing it doesn\'t need');
});

test('Oura\'s day stands: steps after midnight stay on the day before', async () => {
  // 1:30am on Nov 10 in New York. Oura has only its Nov 9, still running.
  oura.days = { '2026-11-09': 8200 };
  const result = await health.syncHealthHistory(await connected({ steps: 0 }), { days: 2, now: at('2026-11-10', '06:30') });
  assert.equal(result.today.steps, undefined);
  const days = await history();
  assert.deepEqual([days['2026-11-09'].steps, days['2026-11-10'].steps], [8200, null]);
  assert.equal((await stored()).steps, 0);
});

test('opening the app syncs Oura, and steps from the browser are refused', async () => {
  oura.days = { [today()]: 6400 };
  await connected();
  const shown = await userdata();
  assert.deepEqual([shown.steps, shown.dataSource, shown.needsReconnect], [6400, 'oura', false]);
  assert.equal((await call('POST', '/api/user/userdata', { googleId: 'u1', steps: 9999 })).status, 409);
  assert.equal((await history())[today()].steps, 6400);
});

test('both scheduled syncs include Oura, and its steps count in a Classic and a Points v2 Challenge', async () => {
  const { morningBackfill } = require('../services/scoring/v2Jobs');
  const backfillStepHistoryAndPoints = require('../scripts/backfillStepHistoryAndPoints');
  await connected();
  const ids = {};
  for (const scoringMode of ['v2', 'classic']) {
    const c = await Challenge.create({ name: scoringMode, scoringMode, startDate: daysAgo(10), endDate: daysAgo(-20), stepGoal: 10000, participants: ['u1'], admin: 'u1' });
    ids[scoringMode] = String(c._id);
    await ChallengeParticipant.create({ challengeId: ids[scoringMode], userId: 'u1' });
  }
  const points = async (mode) => (await ChallengeParticipant.findOne({ challengeId: ids[mode] })).points;
  oura.days = { [daysAgo(1)]: 12000 };
  assert.equal((await morningBackfill()).synced, 1);
  assert.equal((await history())[daysAgo(1)].steps, 12000);
  assert.ok(await points('v2') > 0);

  oura.days = { [daysAgo(1)]: 12000, [daysAgo(5)]: 11000 };
  await backfillStepHistoryAndPoints();
  assert.equal((await history())[daysAgo(5)].steps, 11000);
  assert.equal(await points('classic'), 2);
});

// --- activity and other sources (scoring workouts: oura-workouts.test.js) --------------

const ACTIVITY = { effortPoints: 40, moderateMinutes: 10, vigorousMinutes: 15, strengthSessions: 1 };
const NO_ACTIVITY = { effortPoints: undefined, moderateMinutes: undefined, vigorousMinutes: undefined, strengthSessions: undefined };
const activity = (row) => Object.fromEntries(Object.keys(ACTIVITY).map((f) => [f, row[f]]));
const seedDay = (n, fields) => FitnessHistory.create({ userId: 'u1', date: new Date(`${daysAgo(n)}T00:00:00`), ...fields });

const OURA_STRENGTH = { effortPoints: 0, moderateMinutes: 0, vigorousMinutes: 0, strengthSessions: 1 };
const strengthOn = (ymd) => ({ activity: 'strengthTraining', source: 'confirmed', intensity: 'moderate', start_datetime: `${ymd}T12:00:00-05:00`, end_datetime: `${ymd}T12:30:00-05:00` });

test('connecting Oura replaces another source\'s activity on open days, and its steps where Oura has some', async () => {
  await user({ dataSource: 'whoop', whoopRefreshToken: 'w' });
  await seedDay(1, { steps: 7000, stepsSource: 'whoop', activitySource: 'whoop', ...ACTIVITY });
  await seedDay(2, { steps: 7000, stepsSource: 'whoop', activitySource: 'whoop', ...ACTIVITY }); // Oura has no steps for it
  await seedDay(3, { steps: 7000, stepsSource: 'whoop', activitySource: 'whoop', finalized: true, ...ACTIVITY });
  oura.days = { [daysAgo(1)]: 9000, [daysAgo(3)]: 9000 };
  oura.workouts = [strengthOn(daysAgo(1)), strengthOn(daysAgo(2)), strengthOn(daysAgo(3))];
  assert.equal((await connect()).oura, 'connected');
  await syncsDone();
  const days = await history();
  for (const [n, steps, stepsSource, activitySource, expected] of [
    [1, 9000, 'oura', 'oura', OURA_STRENGTH], [2, 7000, 'whoop', 'oura', OURA_STRENGTH], [3, 7000, 'whoop', 'whoop', ACTIVITY],
  ]) {
    const day = days[daysAgo(n)];
    assert.deepEqual([day.steps, day.stepsSource, day.activitySource], [steps, stepsSource, activitySource], `${n} days ago`);
    assert.deepEqual(activity(day), expected, `${n} days ago`);
  }
});

for (const gone of ['whoop', 'oura']) {
  test(`after moving to Oura, deleting ${gone} data takes only ${gone === 'oura' ? 'the activity' : 'the steps'} of a shared day`, async () => {
    await user({ dataSource: 'whoop', whoopRefreshToken: 'w' });
    await seedDay(1, { steps: 7000, stepsSource: 'whoop', activitySource: 'whoop', ...ACTIVITY });
    oura.workouts = [strengthOn(daysAgo(1))]; // no steps
    oura.personal = { id: 'made-up', weight: null };
    await connect();
    await syncsDone();
    await User.updateOne({ googleId: 'u1' }, { $unset: { whoopRefreshToken: '' } }); // nothing to revoke
    assert.equal((await call('DELETE', `/api/source-data/${gone}`)).status, 200);
    const day = (await history())[daysAgo(1)];
    if (gone === 'oura') {
      assert.deepEqual([day.steps, day.stepsSource, day.activitySource], [7000, 'whoop', undefined]);
      assert.deepEqual(activity(day), NO_ACTIVITY);
    } else {
      assert.deepEqual([day.steps, day.stepsSource, day.activitySource], [null, undefined, 'oura']);
      assert.deepEqual(activity(day), OURA_STRENGTH);
    }
  });
}

// --- weight ----------------------------------------------------------------------

const syncOn = async (ymd) => health.syncHealthHistory(await stored(), { now: at(ymd) });
const weights = async () => Object.fromEntries(Object.entries(await history()).filter(([, r]) => r.weight > 0).map(([d, r]) => [d, r.weight]));
const typeWeight = (ymd, weight) => FitnessHistory.create({ userId: 'u1', date: new Date(`${ymd}T00:00:00`), steps: null, weight, weightSource: 'manual' });

test('a changed weight is recorded once, on the day it is noticed', async () => {
  await connected();
  oura.personal.weight = 80;
  await syncOn('2026-11-08');
  await syncOn('2026-11-09');
  assert.deepEqual(await weights(), { '2026-11-08': 176.4 });
  oura.personal.weight = 81.5;
  await syncOn('2026-11-10');
  await syncOn('2026-11-11');
  assert.deepEqual(await weights(), { '2026-11-08': 176.4, '2026-11-10': 179.7 });
  assert.equal((await history())['2026-11-10'].weightSource, 'oura');
  assert.equal((await stored()).weight, 179.7);
});

test('a typed weight wins on its day, and later syncs don\'t undo it', async () => {
  await connected();
  await typeWeight('2026-11-10', 190);
  await syncOn('2026-11-10'); // Oura says 176.4
  assert.deepEqual(await weights(), { '2026-11-10': 190 });
  await syncOn('2026-11-10');
  await syncOn('2026-11-11');
  assert.deepEqual(await weights(), { '2026-11-10': 190 });
  assert.equal((await stored()).weight, 190);

  oura.personal.weight = 81.5;
  await syncOn('2026-11-12');
  await FitnessHistory.updateOne({ userId: 'u1', weight: 179.7 }, { $set: { weight: 185, weightSource: 'manual' } });
  await syncOn('2026-11-12');
  await syncOn('2026-11-13');
  assert.deepEqual(await weights(), { '2026-11-10': 190, '2026-11-12': 185 });
});

test('a weight Oura doesn\'t have adds nothing, and connecting doesn\'t repeat a weight FitApp already has', async () => {
  await connected();
  for (const weight of [null, undefined, 0]) {
    oura.personal = { id: 'made-up', age: 40, weight };
    await syncOn('2026-11-08');
  }
  assert.deepEqual(await weights(), {});
  await typeWeight('2026-11-05', 176.4);
  oura.personal = { id: 'made-up', weight: 80 };
  await syncOn('2026-11-09');
  assert.deepEqual(await weights(), { '2026-11-05': 176.4 });
});

test('a sync with a User loaded before the change was noticed doesn\'t record it again', async () => {
  // The nightly job loads every User first, and may reach this one after midnight.
  await connected();
  await syncOn('2026-11-09');
  const early = await stored();
  oura.personal.weight = 81.5;
  await syncOn('2026-11-10');
  await health.syncHealthHistory(early, { now: at('2026-11-11') });
  assert.deepEqual(await weights(), { '2026-11-09': 176.4, '2026-11-10': 179.7 });
});

test('Oura\'s and WHOOP\'s profile weights are kept apart', async () => {
  await connected({ profileWeightLbs: 200 });
  await typeWeight('2026-11-09', 176.4);
  await syncOn('2026-11-10');
  assert.deepEqual(await weights(), { '2026-11-09': 176.4 }, 'not compared with WHOOP\'s 200');
  const u = await stored();
  assert.deepEqual([u.profileWeightLbs, u.ouraProfileWeightLbs], [200, 176.4]);
});

test('no response gives Oura\'s weight to another Participant, the Challenge Admin or the bot', async () => {
  await connected();
  await syncOn(today()); // 176.4
  await User.create({ googleId: 'boss', name: 'B' });
  const c = await Challenge.create({ name: 'Autumn', scoringMode: 'v2', startDate: daysAgo(10), endDate: daysAgo(-20), stepGoal: 10000, participants: ['u1', 'boss'], admin: 'boss' });
  for (const userId of ['u1', 'boss']) await ChallengeParticipant.create({ challengeId: String(c._id), userId });
  const board = await call('GET', `/api/leaderboard/${c._id}`, undefined, 'boss');
  assert.equal(board.status, 200);
  assert.match(JSON.stringify(board.body), /u1/);
  assert.doesNotMatch(JSON.stringify(board.body), /176\.4|ouraProfileWeight/);
  assert.equal((await call('GET', '/api/user/userdata?googleId=u1', undefined, 'boss')).status, 403);
  const bot = await fetch(`${app.base}/api/user/userdata`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-bot-secret': process.env.BOT_PASSWORD }, body: JSON.stringify({ googleId: 'u1' }),
  });
  const text = await bot.text();
  assert.equal(bot.status, 200);
  assert.match(text, /u1/);
  assert.doesNotMatch(text, /176\.4|ouraProfileWeight/);
});

// --- tokens ----------------------------------------------------------------------

test('syncs at once, each with its own copy of the User, refresh once and save the new token', async () => {
  oura = fakeOura({ days: { [today()]: 100 }, delayMs: 20 });
  await expired();
  const copies = [await stored(), await stored(), await stored()];
  await Promise.all(copies.map((u) => health.syncHealthHistory(u)));
  assert.equal(oura.refreshes().length, 1);
  const u = await stored();
  assert.deepEqual([u.ouraAccessToken, u.ouraRefreshToken, u.ouraLastError], ['ou-access-1', 'ou-refresh-1', undefined]);
  assert.ok(u.ouraTokenExpiry > Date.now());
});

test('a User loaded before another sync refreshed doesn\'t use the old refresh token, nor save it back', async () => {
  await expired();
  const early = await stored();
  await health.syncHealthHistory(await stored());
  await health.syncHealthHistory(early);
  assert.equal(oura.refreshes().length, 1);

  await User.updateOne({ googleId: 'u1' }, { $set: { ouraTokenExpiry: 1 } });
  await health.syncHealthHistory(await stored()); // second refresh
  early.name = 'B';
  await early.save();
  assert.equal((await stored()).ouraRefreshToken, 'ou-refresh-2');
});

test('every refresh saves the new refresh token, so the next one works', async () => {
  const u = await expired();
  for (let i = 1; i <= 3; i++) {
    await health.syncHealthHistory(await stored());
    assert.equal((await stored()).ouraRefreshToken, `ou-refresh-${i}`);
    await User.updateOne({ googleId: u.googleId }, { $set: { ouraTokenExpiry: 1 } });
  }
});

test('an access token Oura ends early is refreshed once, also for syncs at once', async () => {
  oura = fakeOura({ days: { [today()]: 100 }, delayMs: 20 });
  oura.accessTokens.clear();
  await connected();
  await Promise.all([await stored(), await stored()].map((u) => health.syncHealthHistory(u)));
  assert.equal(oura.refreshes().length, 1);
  assert.equal((await history())[today()].steps, 100);
  assert.equal((await datasource()).needsReconnect, false);
});

test('disconnecting while a token is refreshed ends the new connection too', async () => {
  oura = fakeOura({ delayMs: 50 });
  await expired();
  const sync = health.syncHealthHistory(await stored()).catch((err) => err.code);
  while (!oura.refreshes().length) await new Promise((r) => setTimeout(r, 5));
  assert.equal((await call('POST', '/api/auth/oura/disconnect', {})).status, 200);
  assert.equal(await sync, 'disconnected');
  assert.equal(oura.of('revoke')[0].url.searchParams.get('access_token'), 'ou-access-1');
  const u = await stored();
  assert.deepEqual([u.ouraAccessToken, u.ouraRefreshToken], [undefined, undefined]);
  assert.equal(await FitnessHistory.countDocuments(), 0);
});

// --- when syncing fails ------------------------------------------------------------

const status = async () => {
  await User.updateOne({ googleId: 'u1' }, { $unset: { lastSync: '' } });
  await userdata();
  const d = await datasource();
  return { reconnect: d.needsReconnect, membership: d.ouraMembershipLapsed };
};

test('a connection that stopped working asks to reconnect, and reconnecting clears it', async () => {
  await expired({ ouraRefreshToken: 'used-before' });
  assert.deepEqual(await status(), { reconnect: true, membership: false });
  assert.equal((await connect()).oura, 'connected');
  await syncsDone();
  assert.deepEqual(await status(), { reconnect: false, membership: false });
});

test('a lapsed Membership has its own status, and goes away once syncing works again', async () => {
  await connected();
  for (const detail of ['The user\'s Oura subscription has expired', 'Forbidden']) {
    oura.answers.daily_activity = refused(detail);
    assert.deepEqual(await status(), { reconnect: false, membership: true });
    // Neither an outage nor a refreshed token says anything about the Membership.
    oura.answers.daily_activity = () => json(500, {});
    await User.updateOne({ googleId: 'u1' }, { $set: { ouraTokenExpiry: 1 } });
    assert.deepEqual(await status(), { reconnect: false, membership: true });
    oura.answers = {};
    assert.deepEqual(await status(), { reconnect: false, membership: false });
  }
  assert.ok((await stored()).ouraRefreshToken);
});

test('a permission taken away later asks to reconnect', async () => {
  await connected();
  oura.answers.daily_activity = refused('Missing scopes: daily');
  assert.deepEqual(await status(), { reconnect: true, membership: false });
});

test('a failed weight read doesn\'t stop the steps, and the weight is noticed later', async () => {
  await connected();
  oura.days = { [today()]: 6400 };
  for (const answer of [() => json(500, {}), () => json(429, {}), () => new Response('<html>'), () => { throw new TypeError('fetch failed'); }, refused('Forbidden')]) {
    await FitnessHistory.deleteMany({});
    oura.answers.personal_info = answer;
    await status();
    const day = (await history())[today()];
    assert.deepEqual([day.steps, day.weight], [6400, undefined]);
  }
  oura.answers = {};
  await status();
  assert.equal((await history())[today()].weight, 176.4);
});

test('a refused weight read still says what is wrong, until Oura answers again', async () => {
  await connected();
  oura.days = { [today()]: 6400 };
  const lapsed = { reconnect: false, membership: true };
  const mustReconnect = { reconnect: true, membership: false };
  const fine = { reconnect: false, membership: false };
  for (const [answer, expected] of [
    [refused('Forbidden'), lapsed],
    [refused('The user\'s Oura subscription has expired'), lapsed],
    [refused('Missing scopes: personal'), mustReconnect],
    [() => json(200, { id: 'made-up' }), mustReconnect], // what Oura answers without the permission
    [() => json(401, {}), mustReconnect],
  ]) {
    oura.answers.personal_info = answer;
    assert.deepEqual(await status(), expected);
    assert.equal((await history())[today()].steps, 6400);
    oura.answers.personal_info = () => json(500, {}); // says nothing about it
    assert.deepEqual(await status(), expected);
    oura.answers = {};
    assert.deepEqual(await status(), fine);
  }
  // Also when the steps fail for a passing reason.
  oura.answers = { personal_info: refused('Forbidden'), daily_activity: () => json(500, {}) };
  assert.deepEqual(await status(), lapsed);
});

test('an outage, a rate limit or a wrong FitApp setting doesn\'t ask to reconnect', async () => {
  await expired();
  for (const answer of [json(500, {}), json(429, {}), json(401, { error: 'invalid_client' }), json(400, { error: 'temporarily_unavailable' })]) {
    oura.answers.token = () => answer;
    assert.deepEqual(await status(), { reconnect: false, membership: false });
  }
  assert.equal((await stored()).ouraRefreshToken, 'ou-refresh');
});

// --- Source Lock, switching and disconnecting ----------------------------------------

const lockedChallenge = async () => {
  const c = await Challenge.create({ name: 'Autumn', scoringMode: 'v2', startDate: daysAgo(10), endDate: daysAgo(-20), stepGoal: 10000 });
  await ChallengeParticipant.create({ challengeId: String(c._id), userId: 'u1' });
};
const lockedSource = async () => (await ChallengeParticipant.findOne({ userId: 'u1' })).lockedSource;

for (const from of ['google-fit', 'fitbit', 'none']) {
  test(`${from} may move once to Oura during a Points v2 Challenge, keeping scored days`, async () => {
    await user({ dataSource: from, whoopRefreshToken: 'w' });
    await lockedChallenge();
    await FitnessHistory.create({ userId: 'u1', date: new Date(`${daysAgo(3)}T00:00:00`), steps: 7000, stepsSource: 'google-fit' });
    oura.days = { [daysAgo(3)]: 20000, [daysAgo(2)]: 3000 };
    assert.equal((await connect()).oura, 'connected');
    await syncsDone();
    assert.equal(await lockedSource(), 'oura');
    const days = await history();
    assert.deepEqual([days[daysAgo(3)].steps, days[daysAgo(2)].steps], [7000, 3000]);
    const back = await call('PUT', '/api/user/datasource', { googleId: 'u1', dataSource: 'whoop' });
    assert.equal(back.status, 409);
    assert.match(back.body.error, /locked to Oura/);
  });
}

test('someone locked to another current source can\'t connect Oura, also if they joined halfway', async () => {
  await user(OLD);
  const { body } = await start();
  await lockedChallenge();
  assert.equal((await start()).status, 409);
  const state = new URL(body.url).searchParams.get('state');
  assert.match((await call('GET', `/api/auth/oura/callback?code=good-code&state=${state}`)).location, /reason=locked/);
  assert.equal(await lockedSource(), 'google-health');
  await assertUnchanged();
});

test('switching to Oura needs a connection', async () => {
  await user(OLD);
  const put = () => call('PUT', '/api/user/datasource', { googleId: 'u1', dataSource: 'oura' });
  assert.equal((await put()).status, 400);
  await User.updateOne({ googleId: 'u1' }, { $set: { ouraRefreshToken: 'ou-refresh' } });
  assert.equal((await put()).status, 200);
  assert.equal((await stored()).dataSource, 'oura');
});

const disconnect = (source, body = {}) => call('POST', `/api/auth/${source}/disconnect`, body);

test('disconnecting ends access at Oura, keeps the data, and falls back to another connection', async () => {
  await connected({ googleHealthRefreshToken: 'gh', ouraConsentAt: new Date() });
  await FitnessHistory.create({ userId: 'u1', date: new Date(`${daysAgo(3)}T00:00:00`), steps: 7000, stepsSource: 'oura' });
  assert.deepEqual((await disconnect('oura')).body, { dataSource: 'google-health' });
  assert.equal(oura.of('revoke').length, 1);
  const u = await stored();
  assert.deepEqual([u.ouraAccessToken, u.ouraRefreshToken, u.ouraTokenExpiry], [undefined, undefined, undefined]);
  assert.equal(await FitnessHistory.countDocuments(), 1);
});

test('disconnecting works when Oura is down, and when it is the only source', async () => {
  await connected();
  oura.answers.revoke = () => { throw new TypeError('fetch failed'); };
  assert.deepEqual((await disconnect('oura')).body, { dataSource: 'none' });
  assert.equal((await stored()).ouraRefreshToken, undefined);
});

test('disconnecting the locked source asks first, then stays on it', async () => {
  await connected();
  await lockedChallenge();
  const first = await disconnect('oura');
  assert.equal(first.status, 409);
  assert.match(first.body.error, /Oura is your locked source/);
  assert.ok((await stored()).ouraRefreshToken);
  assert.deepEqual((await disconnect('oura', { confirm: true })).body, { dataSource: 'oura' });
  assert.equal((await datasource()).needsReconnect, true);
});

test('disconnecting another source falls back to Oura, unless it is switched off', async () => {
  for (const [enabled, expected] of [['true', 'oura'], ['false', 'none']]) {
    await User.deleteMany({});
    process.env.OURA_ENABLED = enabled;
    await user({ dataSource: 'google-health', ouraRefreshToken: 'ou-refresh' });
    assert.equal((await disconnect('google-health')).body.dataSource, expected);
    await User.updateOne({ googleId: 'u1' }, { $set: { dataSource: 'whoop' } });
    assert.equal((await disconnect('whoop')).body.dataSource, expected);
  }
});

test('nothing Oura sends or FitApp uses to connect ends up in the logs', async () => {
  const levels = ['log', 'info', 'warn', 'error'];
  const original = levels.map((l) => console[l]);
  let out = '';
  for (const l of levels) console[l] = (...args) => { out += `${args.map(String).join(' ')}\n`; };
  try {
    await user();
    oura.personal = { id: 'person-id', weight: 81.5 };
    await connect();
    await syncsDone();
    await User.updateOne({ googleId: 'u1' }, { $set: { ouraTokenExpiry: 1 } });
    oura.answers.revoke = () => json(401, {});
    await disconnect('oura');
    await connect({ code: 'wrong-code' });
  } finally {
    levels.forEach((l, i) => { console[l] = original[i]; });
  }
  assert.match(out, /connected Oura/);
  assert.doesNotMatch(out, /ou-access|ou-refresh|oura-secret|good-code|wrong-code|person-id|81\.5|179\.7/);
});

test('steps, weights and points of someone on Oura never end up in the logs', async () => {
  // Made-up numbers that can't appear for another reason.
  const [steps, typed, starting] = [14327, 183.7, 197.3];
  const lost = (((starting - typed) / starting) * 100).toFixed(1);
  await connected({ steps, weight: 176.4 });
  oura.days = { [today()]: steps, [daysAgo(1)]: 13579 };
  const ids = [];
  for (const scoringMode of ['classic', 'v2']) {
    const c = await Challenge.create({ name: scoringMode, scoringMode, startDate: daysAgo(10), endDate: daysAgo(-20), stepGoal: 10000, participants: ['u1'], admin: 'u1' });
    await ChallengeParticipant.create({ challengeId: String(c._id), userId: 'u1', startingWeight: starting });
    ids.push(String(c._id));
  }
  const levels = ['log', 'info', 'warn', 'error'];
  const original = levels.map((l) => console[l]);
  let out = '';
  for (const l of levels) console[l] = (...args) => { out += `${require('node:util').format(...args)}\n`; };
  try {
    const ok = async (...args) => assert.equal((await call(...args)).status, 200, args[1]);
    await userdata();
    await ok('GET', '/api/user-data/u1');
    await ok('POST', '/api/sync-step-points', {});
    for (const id of ids) {
      await ok('PUT', `/api/challenge/${id}/participant/u1/weight`, { weight: typed, date: today() });
      await ok('POST', `/api/update-participant/${id}/u1`, {});
      await ok('GET', `/api/leaderboard/${id}`);
    }
    await ok('POST', '/api/save-user', { googleId: 'u1', name: 'A', steps, weight: typed });
    await ok('POST', '/api/user/userdata', { googleId: 'u1', name: 'A', weight: typed, challengeIds: ids });
    await require('../scripts/backfillStepHistoryAndPoints')();
    for (const [path, weight] of [['add-historical-weight', typed], ['update-starting-weight', starting]]) {
      const res = await fetch(`${app.base}/api/admin/${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sign('admin-google-id')}` },
        body: JSON.stringify({ userId: 'u1', challengeId: ids[0], weight, startingWeight: weight, date: daysAgo(2) }),
      });
      assert.equal(res.status, 200, path);
    }
  } finally {
    levels.forEach((l, i) => { console[l] = original[i]; });
  }
  const leaks = out.split('\n').filter((line) => (
    /14,?327|13,?579|183\.7|197\.3|176\.4|\d(\.\d+)?% lost|\d+ (step|weight loss|total)? ?points?\b|oints: \d/i.test(line) || line.includes(lost)));
  assert.deepEqual(leaks, []);
});
