// "Delete my data" for Oura (#51, docs/adr/0006), through the HTTP API with a fake Oura.
// The rules every source shares are in delete-source-data.test.js.
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { sign, startApp } = require('./helpers');
const { syncsDone, connectTestDb, resetTestDb, disconnectTestDb, daysFromToday, ymd } = require('./db');
const { fakeOura, restoreFetch, json } = require('./fakeOura');
const User = require('../models/User');
const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const ChatMessage = require('../models/ChatMessage');
const FitnessHistory = require('../models/FitnessHistory');
const SourceLock = require('../models/SourceLock');

let app;
let oura;
before(async () => {
  process.env.GOOGLE_HEALTH_ENABLED = 'true';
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

const call = async (method, path, body) => {
  const res = await fetch(app.base + path, {
    method, redirect: 'manual',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sign('u1')}` },
    ...(body && { body: JSON.stringify(body) }),
  });
  return { status: res.status, location: res.headers.get('location'), body: await res.json().catch(() => null) };
};
const preview = () => call('GET', '/api/source-data/oura');
const del = () => call('DELETE', '/api/source-data/oura');
const deleted = async () => {
  const res = await del();
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
};
const offered = async () => (await call('GET', '/api/user/datasource?googleId=u1')).body.sourcesWithData;

// Every Oura field a User can have.
const OURA = {
  ouraAccessToken: 'ou-access', ouraRefreshToken: 'ou-refresh', ouraTokenExpiry: Date.now() + 86400e3,
  ouraConnectedAt: new Date('2026-01-01'), ouraLastError: 'membership', ouraConsentAt: new Date('2026-01-01'),
  ouraOAuthState: 'a'.repeat(48), ouraOAuthStateExpiry: new Date(Date.now() + 600e3), ouraProfileWeightLbs: 176.4,
};
const user = (fields = {}) => User.create({ googleId: 'u1', name: 'Ann', email: 'ann@example.com', dataSource: 'oura', ...OURA, ...fields });
const storedUser = () => User.findOne({ googleId: 'u1' }).lean();
const ouraFields = async () => Object.keys(await storedUser()).filter((f) => /oura/i.test(f));
const seed = (offset, fields) => FitnessHistory.create({ userId: 'u1', date: daysFromToday(offset), ...fields });
const day = (offset) => FitnessHistory.findOne({ userId: 'u1', date: daysFromToday(offset) }).lean();
const at = (offset) => ymd(daysFromToday(offset));

async function challenge({ from = -10, to = 10, mode = 'classic', participant = {}, ...fields } = {}) {
  const c = await Challenge.create({
    name: 'Spring', scoringMode: mode, stepGoal: 10000, admin: 'other', participants: ['ann@example.com'],
    startDate: at(from), endDate: at(to), autoFreeze: true, ...fields,
  });
  await ChallengeParticipant.create({ challengeId: String(c._id), userId: 'u1', ...participant });
  return c;
}
const leave = async (c) => assert.equal((await call('DELETE', `/api/leaderboard/${c._id}/participants/u1`)).status, 200);

// --- what goes and what stays ---------------------------------------------------------

test('tokens, connection details, the record of agreement and copies on the User go, and access ends at Oura', async () => {
  assert.deepEqual(Object.keys(User.schema.paths).filter((f) => /oura/i.test(f)).sort(), Object.keys(OURA).sort(), 'this test covers every Oura field');
  await user({ steps: 8000, weight: 176.4, lastSync: new Date() });
  await seed(0, { steps: 8000, weight: 176.4, stepsSource: 'oura', weightSource: 'oura' });
  assert.deepEqual(await deleted(), { dataSource: 'none', steps: 0, weight: null, lastSync: null });
  assert.deepEqual(await ouraFields(), []);
  assert.equal((await storedUser()).weight, undefined);
  assert.equal(await FitnessHistory.countDocuments(), 0);
  assert.deepEqual(oura.calls.map((c) => [c.name, c.url.searchParams.get('access_token')]), [['revoke', 'ou-access']]);
});

test('the button and the deletion work while Oura is switched off', async () => {
  process.env.OURA_ENABLED = 'false';
  await user();
  await seed(-3, { steps: 5000, stepsSource: 'oura' });
  assert.deepEqual(await offered(), ['oura']);
  assert.equal((await preview()).body.days, 1);
  await deleted();
  assert.deepEqual(await ouraFields(), []);
  assert.equal(await FitnessHistory.countDocuments(), 0);
  assert.equal(oura.of('revoke').length, 1, 'access still ends at Oura');
  assert.deepEqual(await offered(), []);
});

test('after disconnecting, the button stays until the data is deleted, also with Oura switched off', async () => {
  await user();
  await seed(-3, { steps: 5000, stepsSource: 'oura' });
  await call('POST', '/api/auth/oura/disconnect', {});
  assert.equal((await day(-3)).steps, 5000, 'disconnecting only stops syncing');
  process.env.OURA_ENABLED = 'false';
  assert.deepEqual(await offered(), ['oura']);
  await deleted();
  assert.deepEqual([await offered(), await ouraFields(), await day(-3)], [[], [], null]);
});

test('days alone are enough for the button', async () => {
  await User.create({ googleId: 'u1', name: 'Ann', dataSource: 'none' });
  await seed(-3, { steps: 5000, stepsSource: 'oura' });
  assert.deepEqual(await offered(), ['oura']);
  await deleted();
  assert.deepEqual(await offered(), []);
});

// --- ending access at Oura ------------------------------------------------------------

test('an expired token is refreshed to end the access, but never stored again', async () => {
  await user({ ouraTokenExpiry: 1 });
  await deleted();
  assert.equal(oura.of('revoke')[0].url.searchParams.get('access_token'), 'ou-access-1');
  assert.deepEqual(await ouraFields(), []);
});

for (const [what, answer] of [['fails', () => json(500, {})], ['can\'t be reached', () => { throw new TypeError('fetch failed'); }], ['never answers', () => new Promise(() => {})]]) {
  test(`the deletion goes through when Oura ${what}, and no token is logged`, async (t) => {
    const logged = [];
    for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, (...args) => logged.push(args.map(String).join(' ')));
    oura.answers.revoke = answer;
    await user();
    await seed(-1, { steps: 5000, stepsSource: 'oura' });
    await deleted();
    assert.deepEqual([await ouraFields(), await day(-1)], [[], null]);
    assert.doesNotMatch(logged.join('\n'), /ou-access|ou-refresh/);
  });
}

// --- blocking -------------------------------------------------------------------------

test('a running Challenge blocks it by name; it works right after leaving, and the Source Lock stays', async () => {
  await user();
  await seed(-3, { steps: 5000, stepsSource: 'oura' });
  const c = await challenge({ mode: 'v2' });
  assert.deepEqual((await preview()).body.blocking.map((b) => b.name), ['Spring']);
  const res = await del();
  assert.equal(res.status, 409);
  assert.match(res.body.error, /"Spring"/);
  assert.equal((await day(-3)).steps, 5000);
  assert.equal((await ouraFields()).length, Object.keys(OURA).length);
  assert.equal(oura.calls.length, 0, 'still connected at Oura');

  await leave(c);
  assert.equal((await deleted()).dataSource, 'oura', 'still locked, so no other source fills in');
  assert.equal((await SourceLock.findOne({ userId: 'u1' })).lockedSource, 'oura');
  assert.equal((await call('GET', '/api/auth/google-health/url')).status, 409, 'no way to switch');
  assert.equal((await call('POST', '/api/auth/oura/url', { agreed: true })).status, 200);
});

test('after the Official Result it works, cards go, and points and percentage stay', async () => {
  await user({ weight: 180 });
  await seed(-20, { steps: 12000, weight: 180, stepsSource: 'oura', weightSource: 'oura', finalized: true });
  const c = await challenge({
    from: -30, to: -15, officialResultAt: daysFromToday(-13),
    participant: { startingWeight: 200, finalWeight: 180, lastWeight: 180, weightLossPercentage: 10, points: 12 },
  });
  await ChatMessage.create({ challengeId: String(c._id), sender: 'Bot', message: 'm', messageType: 'stepGoalCard', isBot: true, userId: 'u1', announcementKey: `step-goal:${c._id}:u1:${at(-20)}`, timestamp: daysFromToday(-19) });
  await deleted();
  const p = await ChallengeParticipant.findOne({ userId: 'u1' }).lean();
  assert.deepEqual([p.weightLossPercentage, p.points, p.finalWeight, p.lastWeight], [10, 12, undefined, undefined]);
  assert.equal(await ChatMessage.countDocuments(), 0);
  assert.equal(await day(-20), null);
});

// --- agreement and reconnecting -------------------------------------------------------

const agree = async () => new URL((await call('POST', '/api/auth/oura/url', { agreed: true })).body.url).searchParams.get('state');
const comeBack = async (state) => (await call('GET', `/api/auth/oura/callback?code=good-code&state=${state}`)).location;

test('someone who agreed but never connected can delete that record, and the attempt ends', async () => {
  await User.create({ googleId: 'u1', name: 'Ann', dataSource: 'none' });
  const state = await agree();
  assert.deepEqual(await offered(), ['oura']);
  await deleted();
  assert.deepEqual([await ouraFields(), await offered()], [[], []]);
  assert.match(await comeBack(state), /oura=error&reason=expired/);
  assert.deepEqual(oura.calls, []);
});

test('reconnecting needs a new agreement, and imports the last 30 days and an unchanged weight again', async () => {
  for (let i = 0; i < 35; i++) oura.days[at(-i)] = 7000;
  await user();
  await seed(-10, { steps: 5000, weight: 176.4, stepsSource: 'oura', weightSource: 'oura', finalized: true });
  await deleted();
  assert.equal((await call('POST', '/api/auth/oura/url', {})).status, 400);
  assert.match(await comeBack(await agree()), /oura=connected/);
  await syncsDone();
  assert.equal(await FitnessHistory.countDocuments({ steps: 7000, stepsSource: 'oura' }), 30);
  assert.equal((await day(0)).weight, 176.4);
  assert.ok((await storedUser()).ouraConsentAt);
});

// --- at the same time -----------------------------------------------------------------

// Holds Oura's answer back until release() is called; `asked` resolves when it is requested.
function hold(name, answer) {
  let release;
  let onAsked;
  const asked = new Promise((r) => { onAsked = r; });
  const released = new Promise((r) => { release = r; });
  oura.answers[name] = async () => { onAsked(); await released; return answer(); };
  return { asked, release };
}

test('deleting while a connection is being made leaves nothing connected without an agreement', async () => {
  await User.create({ googleId: 'u1', name: 'Ann', dataSource: 'none' });
  const { asked, release } = hold('workout', () => json(200, { data: [], next_token: null }));
  const back = comeBack(await agree());
  await asked;
  await deleted();
  release();
  assert.match(await back, /oura=error/);
  await syncsDone();
  assert.deepEqual([await ouraFields(), (await storedUser()).dataSource], [[], 'none']);
  assert.equal(await FitnessHistory.countDocuments(), 0);
  assert.equal(oura.of('revoke').length, 1, 'the new access ends at Oura too');
});

test('a sync or token refresh that was running brings nothing back, and the newest access ends', async () => {
  await user({ ouraTokenExpiry: 1 });
  oura.days[at(0)] = 7000;
  const { asked, release } = hold('token', () => {
    oura.accessTokens.add('ou-late');
    return json(200, { access_token: 'ou-late', refresh_token: 'ou-late-refresh', expires_in: 86400 });
  });
  const sync = call('GET', '/api/user/userdata?googleId=u1');
  await asked;
  const deletion = del();
  release();
  assert.equal((await deletion).status, 200);
  await sync;
  assert.deepEqual(await ouraFields(), []);
  assert.equal(await FitnessHistory.countDocuments(), 0);
  assert.equal(oura.of('revoke')[0].url.searchParams.get('access_token'), 'ou-late');
});
