// "Delete my data" for the Legacy Sources, Google Fit and Fitbit (#46, docs/adr/0006),
// through the HTTP API with fake source servers. The rules they share with the current
// Data Sources are tested in delete-source-data.test.js.
process.env.FITBIT_CLIENT_ID = 'test-client';
process.env.FITBIT_CLIENT_SECRET = 'test-secret';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { sign, startApp } = require('./helpers');
const { connectTestDb, resetTestDb, disconnectTestDb, daysFromToday, ymd } = require('./db');
const User = require('../models/User');
const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const ChatMessage = require('../models/ChatMessage');
const FitnessHistory = require('../models/FitnessHistory');
const recordDayOrigins = require('../scripts/recordDayOrigins');
const { syncGoogleFitHistoryForUser } = require('../scripts/backfillStepHistoryAndPoints');

let app;
const realFetch = global.fetch;
let calls; // requests to the sources
let answers; // host -> answer, instead of the usual one

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
// Google Fit reports 7000 steps and 90 kg for each of these days.
const googleFitDays = (offsets) => json({
  bucket: offsets.map((offset) => ({
    startTimeMillis: daysFromToday(offset).getTime(),
    dataset: [
      { dataTypeName: 'com.google.step_count.delta', point: [{ value: [{ intVal: 7000 }] }] },
      { dataTypeName: 'com.google.weight', point: [{ value: [{ fpVal: 90 }] }] },
    ],
  })),
});
async function fakeSources(url, opts = {}) {
  const u = new URL(String(url));
  if (u.hostname === '127.0.0.1') return realFetch(url, opts);
  calls.push({ host: u.hostname, path: u.pathname, body: String(opts.body || '') });
  if (answers[u.hostname]) return answers[u.hostname](u, opts);
  if (u.pathname.endsWith('dataset:aggregate')) return googleFitDays([-1, 0]);
  if (u.hostname === 'api.fitbit.com') return json({ errors: [] }, 410);
  return json({});
}

before(async () => {
  process.env.GOOGLE_HEALTH_ENABLED = 'true';
  process.env.WHOOP_ENABLED = 'true';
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
  answers = {};
  global.fetch = fakeSources;
});

const call = async (method, path, body) => {
  const res = await realFetch(app.base + path, {
    method, redirect: 'manual',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sign('u1')}` },
    ...(body && { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const deleted = async (source, query = '') => {
  const res = await call('DELETE', `/api/source-data/${source}${query}`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
};
const status = async () => (await call('GET', '/api/user/datasource?googleId=u1')).body;
const offered = async () => (await status()).sourcesWithData;

const FIT = { accessToken: 'fit-access', refreshToken: 'fit-refresh', tokenExpiry: Date.now() + 5 * 86400e3 };
const FITBIT = { fitbitAccessToken: 'fb-access', fitbitRefreshToken: 'fb-refresh', fitbitTokenExpiry: Date.now() + 5 * 86400e3, fitbitUserId: 'FB1' };
const HEALTH = {
  googleHealthAccessToken: 'gh-access', googleHealthRefreshToken: 'gh-refresh', googleHealthTokenExpiry: Date.now() + 86400e3,
  googleHealthConnectedAt: new Date('2026-01-01'), oauthType: 'google',
};
const WHOOP = { whoopAccessToken: 'wh-access', whoopRefreshToken: 'wh-refresh', whoopTokenExpiry: Date.now() + 86400e3, whoopConnectedAt: new Date('2026-01-01') };
const user = (fields = {}) => User.create({ googleId: 'u1', name: 'Ann', email: 'ann@example.com', dataSource: 'google-fit', ...fields });
const storedUser = () => User.findOne({ googleId: 'u1' }).lean();
const seed = (offset, fields) => FitnessHistory.create({ userId: 'u1', date: daysFromToday(offset), ...fields });
const day = (offset) => FitnessHistory.findOne({ userId: 'u1', date: daysFromToday(offset) }).lean();
const at = (offset) => ymd(daysFromToday(offset));
async function join({ from = -10, to = 10, mode = 'classic', participant = {}, ...fields } = {}) {
  const c = await Challenge.create({
    name: 'Spring', scoringMode: mode, stepGoal: 10000, admin: 'other', participants: ['ann@example.com'],
    startDate: at(from), endDate: at(to), autoFreeze: true, ...fields,
  });
  await ChallengeParticipant.create({ challengeId: String(c._id), userId: 'u1', ...participant });
  return c;
}
const leave = async (c) => assert.equal((await call('DELETE', `/api/leaderboard/${c._id}/participants/u1`)).status, 200);

// --- the same rules as for current Data Sources ---------------------------------------

for (const [source, connection] of [['google-fit', FIT], ['fitbit', FITBIT]]) {
  test(`${source}: its data, copies, cards and connection go, and no Legacy Source becomes active`, async () => {
    await user({ ...FIT, ...FITBIT, dataSource: source, steps: 8000, weight: 190, lastSync: new Date() });
    await seed(0, { steps: 8000, weight: 190, stepsSource: source, weightSource: source });
    await seed(-20, { steps: 5000, weight: 188, stepsSource: source, weightSource: 'manual' });
    await seed(-21, { steps: 6000, weight: 187, stepsSource: 'whoop', weightSource: 'google-health', finalized: true });
    const c = await join({ from: -40, to: -15, officialResultAt: daysFromToday(-14), participant: { lastWeight: 190, points: 7, weightLossPercentage: 3 } });
    await ChatMessage.create({ challengeId: String(c._id), sender: 'Bot', message: 'm', messageType: 'stepGoalCard', isBot: true, userId: 'u1', announcementKey: `step-goal:${c._id}:u1:${at(-20)}`, timestamp: new Date() });
    const other = await day(-21);

    const shown = (await call('GET', `/api/source-data/${source}`)).body;
    assert.deepEqual([shown.days, shown.weights, shown.typedWeights, shown.cards, shown.blocking], [2, 1, 1, 1, []]);
    assert.deepEqual(await deleted(source), { dataSource: 'none', steps: 0, weight: 188, lastSync: null });

    assert.equal(await day(0), null);
    assert.deepEqual([(await day(-20)).steps, (await day(-20)).weight], [null, 188]);
    assert.deepEqual(await day(-21), other);
    assert.equal(await ChatMessage.countDocuments(), 0);
    const p = await ChallengeParticipant.findOne({ userId: 'u1' }).lean();
    assert.deepEqual([p.lastWeight, p.points, p.weightLossPercentage], [undefined, 7, 3]);
    const u = await storedUser();
    for (const field of Object.keys(connection)) assert.equal(u[field], undefined, field);
    const rest = source === 'fitbit' ? FIT : FITBIT;
    for (const field of Object.keys(rest)) assert.ok(u[field], `${field} is another source's`);
  });

  test(`${source}: a Challenge that uses it blocks the deletion until the User leaves`, async () => {
    await user({ ...connection, dataSource: source });
    await seed(-3, { steps: 5000, stepsSource: source });
    const c = await join({ mode: 'v2' });
    const res = await call('DELETE', `/api/source-data/${source}`);
    assert.equal(res.status, 409);
    assert.deepEqual(res.body.blocking.map((b) => b.name), ['Spring']);
    assert.equal((await day(-3)).steps, 5000);
    await leave(c);
    assert.equal((await deleted(source)).dataSource, source, 'the Source Lock stays');
    assert.equal((await call('GET', '/api/auth/whoop/url')).status, 200, 'the one move is still open');
  });

  test(`${source}: the User's current Data Source isn't touched`, async () => {
    await user({ ...connection, ...WHOOP, dataSource: 'whoop', steps: 4000, weight: 185, profileWeightLbs: 185 });
    await seed(0, { steps: 4000, weight: 185, stepsSource: 'whoop', weightSource: 'whoop' });
    await seed(-40, { steps: 5000, weight: 199, stepsSource: source, weightSource: source });
    const today = await day(0);
    const { dataSource, steps, weight } = await deleted(source);
    assert.deepEqual([dataSource, steps, weight], ['whoop', 4000, 185]);
    assert.deepEqual(await day(0), today);
    assert.equal(await day(-40), null);
    const u = await storedUser();
    assert.ok(u.whoopRefreshToken);
    assert.equal(u.profileWeightLbs, 185);
  });
}

// --- when the button shows ------------------------------------------------------------

test('a Legacy Source is offered only with data or a connection from it', async () => {
  await user({ dataSource: 'whoop', ...WHOOP });
  await seed(-1, { steps: 5000, stepsSource: 'whoop' });
  await seed(-2, { steps: 5000, weight: 190, source: 'manual' }); // steps from anywhere, a typed weight
  assert.deepEqual(await offered(), ['whoop']);
  await User.updateOne({ googleId: 'u1' }, { $set: { fitbitUserId: 'FB1' } });
  await seed(-3, { steps: 5000, source: 'google-fit' });
  assert.deepEqual((await offered()).sort(), ['fitbit', 'google-fit', 'whoop']);
  await deleted('fitbit');
  await deleted('google-fit');
  assert.deepEqual(await offered(), ['whoop']);
});

for (const [what, prepare] of [
  ['before', async () => {}],
  ['after', () => recordDayOrigins({ apply: true, log: () => {} })],
]) {
  test(`days with the generic label of old uploads count as Google Fit's, ${what} their origins are recorded`, async () => {
    for (const row of [{ steps: 5000, source: 'sync' }, { steps: null, weight: 190, source: 'sync' }]) {
      await resetTestDb();
      await user({ dataSource: 'none' });
      await seed(-1, row);
      await prepare();
      assert.deepEqual(await offered(), ['google-fit']);
      await deleted('google-fit', '?unknownWeights=true');
      assert.equal(await day(-1), null);
      assert.deepEqual(await offered(), []);
    }
  });
}

for (const first of ['google-fit', 'whoop']) {
  test(`weights of unknown origin kept when deleting ${first} can still be deleted later`, async () => {
    await user({ dataSource: 'none' });
    await seed(-1, { steps: 5000, weight: 190, source: 'sync' });
    await deleted(first);
    assert.deepEqual([(await day(-1)).steps, (await day(-1)).weight], [null, 190]);
    await recordDayOrigins({ apply: true, log: () => {} });
    assert.deepEqual(await offered(), ['google-fit']);
    await deleted('google-fit', '?unknownWeights=true');
    assert.equal(await FitnessHistory.countDocuments(), 0);
    assert.deepEqual(await offered(), []);
  });
}

// --- ending the connection ------------------------------------------------------------

const revoked = () => calls.filter((c) => c.path === '/revoke').map((c) => c.body);

test('the Google Fit grant is revoked at Google, and the User stays signed in', async () => {
  await user(FIT);
  await deleted('google-fit');
  assert.deepEqual(revoked(), ['token=fit-refresh']);
  const renewed = await call('POST', '/api/auth/token', { googleId: 'u1' });
  assert.equal(renewed.status, 200);
});

test('Google Fit isn\'t revoked while Google Health is connected: Google would end both', async () => {
  await user({ ...FIT, ...HEALTH, dataSource: 'google-health' });
  assert.equal((await deleted('google-fit')).dataSource, 'google-health');
  assert.deepEqual(revoked(), []);
  const u = await storedUser();
  assert.ok(u.googleHealthRefreshToken);
  assert.equal(u.accessToken, undefined);
  await deleted('google-health');
  assert.deepEqual(revoked(), ['token=gh-refresh'], 'ends both');
});

test('Google Health isn\'t revoked while the User is still on Google Fit', async () => {
  await user({ ...FIT, ...HEALTH, oauthType: undefined });
  await seed(-1, { steps: 5000, stepsSource: 'google-health' });
  assert.equal((await deleted('google-health')).dataSource, 'google-fit');
  assert.deepEqual(revoked(), []);
  assert.ok((await storedUser()).refreshToken);
  assert.equal((await storedUser()).googleHealthRefreshToken, undefined);
});

for (const [what, answer] of [['answers 410', () => json({}, 410)], ['can\'t be reached', () => { throw new Error('down'); }], ['never answers', () => new Promise(() => {})]]) {
  test(`the deletion goes through when the old service ${what}`, async () => {
    answers = { 'api.fitbit.com': answer, 'oauth2.googleapis.com': answer };
    await user({ ...FIT, ...FITBIT, dataSource: 'fitbit' });
    await seed(-1, { steps: 5000, stepsSource: 'fitbit' });
    await seed(-2, { steps: 5000, stepsSource: 'google-fit' });
    await deleted('fitbit');
    await deleted('google-fit');
    assert.equal(await FitnessHistory.countDocuments(), 0);
    assert.deepEqual(await offered(), []);
  });
}

// --- leftover Google Fit code ---------------------------------------------------------

const snapshot = async () => JSON.stringify([await storedUser(), await FitnessHistory.find().lean(), await ChallengeParticipant.find().lean()]);
const UPLOADS = [
  { steps: 9000, weight: 191 }, { steps: 9000 }, { weight: 191 }, { steps: 0, weight: null },
  { steps: 9000, weight: 191, date: at(-5) }, { weight: 191, date: at(-5) }, { steps: 9000, weight: 191, date: at(-400) },
];

for (const [what, prepare] of [
  ['a User with no source left', () => user({ ...FIT, dataSource: 'google-fit' })],
  ['a User the Source Lock keeps on Google Fit', async () => {
    await user({ ...FIT, dataSource: 'google-fit' });
    await leave(await join({ mode: 'v2' }));
  }],
  ['a User on WHOOP', () => user({ ...FIT, ...WHOOP, dataSource: 'whoop' })],
]) {
  test(`an old version of the app can't bring Google Fit data back: ${what}`, async () => {
    await prepare();
    await seed(-5, { steps: 5000, weight: 191, stepsSource: 'google-fit', weightSource: 'google-fit' });
    await join({ from: 3 });
    await deleted('google-fit');
    const before = await snapshot();
    for (const upload of UPLOADS) {
      for (const path of ['/api/user/userdata', '/api/save-user']) {
        assert.equal((await call('POST', path, { googleId: 'u1', name: 'Ann', ...upload })).status, 410, `${path} ${JSON.stringify(upload)}`);
      }
    }
    assert.equal((await call('POST', '/api/save-user', { googleId: 'u1', name: 'Ann', accessToken: 'browser', refreshToken: null, tokenExpiry: Date.now() + 3600e3 })).status, 410);
    assert.equal((await call('GET', '/api/auth/refresh-google-fit-token/u1')).status, 410);
    assert.equal(await snapshot(), before);

    calls = [];
    await call('GET', '/api/sync-google-fit/u1');
    await syncGoogleFitHistoryForUser(await User.findOne({ googleId: 'u1' }), 3);
    if (!(await storedUser()).whoopRefreshToken) await call('GET', '/api/user/userdata?googleId=u1');
    assert.deepEqual(calls, []);
    assert.equal(await FitnessHistory.countDocuments(), 0);
    assert.ok(!(await offered()).includes('google-fit'));
    assert.equal((await status()).googleFitDeleted, true);
  });
}

test('typed weights keep working after the deletion', async () => {
  await user(FIT);
  const c = await join({ from: 0 });
  await leave(c);
  await deleted('google-fit');
  const next = await join({ from: 0, mode: 'classic' });
  const res = await call('PUT', `/api/challenge/${next._id}/participant/u1/weight`, { weight: 188, date: at(0) });
  assert.equal(res.status, 200);
  assert.deepEqual([(await day(0)).weight, (await day(0)).weightSource], [188, 'manual']);
  assert.equal((await storedUser()).weight, 188);
  assert.equal((await call('POST', '/api/user/userdata', { googleId: 'u1', steps: 9000, weight: 195 })).status, 410);
  assert.equal((await day(0)).weight, 188);
  assert.deepEqual(await offered(), []);
});

test('Google Fit uploads still work for a User who deleted another source', async () => {
  await user({ ...FIT, ...FITBIT });
  await deleted('fitbit');
  assert.equal((await call('POST', '/api/user/userdata', { googleId: 'u1', name: 'Ann', steps: 9000, weight: 191 })).status, 200);
  assert.deepEqual([(await day(0)).steps, (await day(0)).stepsSource], [9000, 'google-fit']);
});

for (const scope of ['openid email profile', 'openid email https://www.googleapis.com/auth/fitness.activity.read']) {
  test(`signing in again (${scope.split(' ').at(-1)}) doesn't reconnect Google Fit`, async () => {
    await user(FIT);
    await deleted('google-fit');
    const { OAuth2Client } = require('google-auth-library');
    const { google } = require('googleapis');
    const real = { getToken: OAuth2Client.prototype.getToken, oauth2: google.oauth2 };
    OAuth2Client.prototype.getToken = async () => ({ tokens: { access_token: 'again', refresh_token: 'again-r', expiry_date: 1, scope } });
    google.oauth2 = () => ({ userinfo: { get: async () => ({ data: { id: 'u1', email: 'ann@example.com', name: 'Ann' } }) } });
    try {
      assert.equal((await call('GET', '/api/auth/google/callback?code=c')).status, 302);
    } finally {
      OAuth2Client.prototype.getToken = real.getToken;
      google.oauth2 = real.oauth2;
    }
    const u = await storedUser();
    assert.deepEqual([u.accessToken, u.refreshToken, u.tokenExpiry, u.dataSource], [undefined, undefined, undefined, 'none']);
    assert.equal((await call('POST', '/api/user/userdata', { googleId: 'u1', steps: 9000 })).status, 410);
  });
}

// --- syncing at the same time ---------------------------------------------------------

for (const [source, host, connection, path] of [
  ['google-fit', 'www.googleapis.com', FIT, '/api/user/userdata?googleId=u1'],
  ['google-fit', 'www.googleapis.com', FIT, '/api/sync-google-fit/u1'],
  ['google-fit', 'www.googleapis.com', FIT, 'nightly'],
  ['fitbit', 'api.fitbit.com', FITBIT, '/api/user/userdata?googleId=u1'],
]) {
  test(`${source}: a sync (${path}) that was running doesn't bring the data back`, async () => {
    await user({ ...connection, dataSource: source, steps: 8000, weight: 190 });
    await seed(-1, { steps: 8000, weight: 190, stepsSource: source, weightSource: source });
    let release;
    let asked;
    const waiting = new Promise((r) => { asked = r; });
    const released = new Promise((r) => { release = r; });
    answers[host] = async () => { asked(); await released; return source === 'fitbit' ? json({}, 410) : googleFitDays([-1, 0]); };
    const sync = path === 'nightly' ? syncGoogleFitHistoryForUser(await User.findOne({ googleId: 'u1' }), 3) : call('GET', path);
    await waiting;
    try {
      await deleted(source);
    } finally {
      release();
    }
    const shown = await sync;
    if (shown) assert.ok(!/8000|190/.test(JSON.stringify(shown.body)), JSON.stringify(shown.body));
    assert.equal(await FitnessHistory.countDocuments(), 0);
    const u = await storedUser();
    assert.deepEqual([u.steps, u.weight, u.dataSource], [0, undefined, 'none']);
  });
}

test('uploads and a deletion at once leave nothing', async () => {
  await user(FIT);
  const upload = (n) => call('POST', n % 2 ? '/api/user/userdata' : '/api/save-user', { googleId: 'u1', name: 'Ann', steps: 9000 + n, weight: 191, date: at(-n), accessToken: 'browser' });
  await Promise.all([upload(0), upload(1), upload(2), call('DELETE', '/api/source-data/google-fit'), upload(3), upload(4), upload(5)]);
  assert.equal(await FitnessHistory.countDocuments(), 0);
  const u = await storedUser();
  assert.deepEqual([u.accessToken, u.steps, u.weight], [undefined, 0, undefined]);
});

test('a token refresh that was running doesn\'t store the token again', async () => {
  const { OAuth2Client } = require('google-auth-library');
  const real = OAuth2Client.prototype.refreshAccessToken;
  let release;
  let asked;
  const waiting = new Promise((r) => { asked = r; });
  const released = new Promise((r) => { release = r; });
  OAuth2Client.prototype.refreshAccessToken = async () => { asked(); await released; return { credentials: { access_token: 'new', expiry_date: Date.now() + 3600e3 } }; };
  try {
    await user({ ...FIT, tokenExpiry: 1 });
    const sync = call('GET', '/api/user/userdata?googleId=u1');
    await waiting;
    try {
      await deleted('google-fit');
    } finally {
      release();
    }
    await sync;
  } finally {
    OAuth2Client.prototype.refreshAccessToken = real;
  }
  const u = await storedUser();
  assert.deepEqual([u.accessToken, u.tokenExpiry], [undefined, undefined]);
});
