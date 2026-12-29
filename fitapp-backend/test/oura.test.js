// Oura connection and steps (#47), against a fake Oura server. All data is made up.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { sign, startApp } = require('./helpers');
const { connectTestDb, resetTestDb, disconnectTestDb, daysFromToday } = require('./db');
const User = require('../models/User');
const FitnessHistory = require('../models/FitnessHistory');
const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const oura = require('../services/health/oura');
const health = require('../services/health');
const ouraAuth = require('../utils/ouraAuth');

const NOW = new Date('2026-11-09T20:00:00Z');
const ALL = 'personal daily workout heartrate';

let app;
const realFetch = global.fetch;
let calls = [];

// Stands in for Oura. `status(path)` overrides the answer of a data endpoint. Like the real
// one, it accepts each refresh token once and may not say which scopes were granted.
function fakeOura({ scope, days = [], status = () => 200, delayMs = 0, refreshError } = {}) {
  calls = [];
  let refreshes = 0;
  let liveRefreshToken = 'refresh-0';
  global.fetch = async (url, opts = {}) => {
    const u = new URL(String(url));
    if (!u.hostname.endsWith('ouraring.com')) return realFetch(url, opts);
    const json = (code, body) => new Response(JSON.stringify(body), { status: code, headers: { 'Content-Type': 'application/json' } });
    calls.push({ path: u.pathname, query: u.searchParams, headers: opts.headers || {}, body: String(opts.body || '') });
    if (u.pathname === '/oauth/token') {
      const params = new URLSearchParams(String(opts.body));
      if (params.get('grant_type') === 'authorization_code') {
        return json(200, { token_type: 'bearer', access_token: 'access-0', refresh_token: 'refresh-0', expires_in: 86400, ...(scope === undefined ? {} : { scope }) });
      }
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      if (refreshError) return json(refreshError.status, { error: refreshError.error });
      if (params.get('refresh_token') !== liveRefreshToken) return json(400, { error: 'invalid_grant' });
      refreshes++;
      liveRefreshToken = `refresh-${refreshes}`;
      return json(200, { token_type: 'bearer', access_token: `access-${refreshes}`, refresh_token: liveRefreshToken, expires_in: 86400 });
    }
    if (u.pathname === '/oauth/revoke') return json(200, {});
    const path = u.pathname.replace('/v2/usercollection/', '');
    const code = status(path, opts.headers?.Authorization);
    if (code !== 200) return json(code, { detail: 'refused' });
    if (path !== 'daily_activity') return json(200, { data: [] });
    // Two pages
    const half = Math.ceil(days.length / 2);
    return u.searchParams.get('next_token')
      ? json(200, { data: days.slice(half), next_token: null })
      : json(200, { data: days.slice(0, half), next_token: days.length > 1 ? 'p2' : null });
  };
}
const tokenCalls = () => calls.filter((c) => c.path === '/oauth/token');

before(async () => {
  process.env.OURA_CLIENT_ID = 'oura-client';
  process.env.OURA_CLIENT_SECRET = 'oura-secret';
  process.env.GOOGLE_REDIRECT_URI = 'https://fitappdevbackend.herringm.com/api/auth/google/callback';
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
  process.env.OURA_ENABLED = 'true';
  fakeOura();
});

const load = () => User.findOne({ googleId: 'u1' });
const connected = (extra = {}) => User.create({
  googleId: 'u1', name: 'T', dataSource: 'oura', ouraAccessToken: 'access-0', ouraRefreshToken: 'refresh-0',
  ouraTokenExpiry: Date.now() + 3600e3, ouraConnectedAt: new Date(), ouraConsentAt: new Date(), ...extra,
});
const expired = { ouraTokenExpiry: Date.now() - 1000 };
async function api(method, path, body, googleId = 'u1') {
  const res = await realFetch(`${app.base}/api${path}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sign(googleId)}` }, body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
async function connect(params = { code: 'abc' }) {
  const { body } = await api('POST', '/auth/oura/url', { agreed: true });
  const state = new URL(body.url).searchParams.get('state');
  return { state, result: await callback({ ...params, state }) };
}
async function callback(params) {
  const res = await realFetch(`${app.base}/api/auth/oura/callback?${new URLSearchParams(params)}`, { redirect: 'manual' });
  const { searchParams } = new URL(res.headers.get('location'));
  return [searchParams.get('oura'), searchParams.get('reason')].filter(Boolean).join(':');
}
async function rows() {
  return Object.fromEntries((await FitnessHistory.find({ userId: 'u1' }).lean()).map((r) => [health.todayYmd(r.date), r]));
}
const at = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };

// --- switched off ----------------------------------------------------------------

test('switched off: the routes refuse and nothing syncs', async () => {
  process.env.OURA_ENABLED = 'false';
  await connected();
  assert.equal((await api('POST', '/auth/oura/url', { agreed: true })).status, 404);
  assert.equal((await api('POST', '/auth/oura/disconnect', {})).status, 404);
  assert.equal((await api('PUT', '/user/datasource', { googleId: 'u1', dataSource: 'oura' })).status, 404);
  assert.equal(await callback({ code: 'x', state: 'y' }), 'error:disabled');
  assert.equal((await api('GET', '/user/datasource?googleId=u1')).body.ouraEnabled, false);
  assert.equal(await health.syncHealthHistory(await load()), null);
  assert.equal(calls.length, 0);
});

// --- connecting ------------------------------------------------------------------

test('no connection without agreement, and the date is saved', async () => {
  await User.create({ googleId: 'u1', name: 'T', dataSource: 'none' });
  assert.equal((await realFetch(`${app.base}/api/auth/oura/url`, { method: 'POST' })).status, 401);
  for (const body of [{}, { agreed: false }, { agreed: 'yes' }]) {
    const refused = await api('POST', '/auth/oura/url', body);
    assert.equal(refused.status, 400);
    assert.equal(refused.body.consentRequired, true);
  }
  assert.equal((await load()).ouraOAuthState, undefined);

  const { status, body } = await api('POST', '/auth/oura/url', { agreed: true });
  assert.equal(status, 200);
  assert.ok(Date.now() - (await load()).ouraConsentAt < 60e3);
  const url = new URL(body.url);
  assert.equal(url.origin + url.pathname, 'https://cloud.ouraring.com/oauth/authorize');
  assert.equal(url.searchParams.get('scope'), ALL);
  assert.equal(url.searchParams.get('redirect_uri'), 'https://fitappdevbackend.herringm.com/api/auth/oura/callback');
  assert.equal((await api('POST', '/auth/oura/url', {})).status, 200, 'agreed before');
});

test('connecting makes Oura the source, encrypts its tokens and imports 30 days; the state works once', async () => {
  const today = health.todayYmd();
  fakeOura({ days: [{ day: today, steps: 1234 }] });
  await User.create({ googleId: 'u1', name: 'T', dataSource: 'fitbit', fitbitAccessToken: 'old' });
  const { state, result } = await connect();
  assert.equal(result, 'connected');
  const u = await load();
  assert.equal(u.dataSource, 'oura');
  assert.equal(u.ouraRefreshToken, 'refresh-0');
  assert.equal(u.fitbitAccessToken, undefined);
  const raw = await User.collection.findOne({ googleId: 'u1' });
  assert.ok(raw.ouraAccessToken && !raw.ouraAccessToken.includes('access-0'));
  assert.ok(raw.ouraRefreshToken && !raw.ouraRefreshToken.includes('refresh-0'));
  assert.equal(await callback({ code: 'abc', state }), 'error:expired');

  for (let i = 0; i < 100 && !(await rows())[today]; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal((await rows())[today].steps, 1234);
  const read = calls.filter((c) => c.path.endsWith('daily_activity')).at(-1);
  const asked = (Date.parse(read.query.get('end_date')) - Date.parse(read.query.get('start_date'))) / 86400e3;
  assert.equal(asked, 31, '30 days with one extra on each side');
});

test('a failed connection says why and changes nothing', async () => {
  const cases = [
    ['error:scopes', { scope: 'personal daily workout' }],
    ['error:scopes', { status: (p) => (p === 'heartrate' ? 403 : 200) }],
    ['error:scopes', { status: (p) => (p === 'personal_info' ? 401 : 200) }],
    ['error:membership', { status: () => 403 }],
    ['error:membership', { status: (p) => (p === 'personal_info' ? 200 : 403) }],
    ['error:http_500', { status: (p) => (p === 'workout' ? 500 : 200) }],
  ];
  // First without Oura, then with an earlier Oura connection.
  for (const extra of [{}, { ouraAccessToken: 'mine', ouraRefreshToken: 'mine-too', ouraConnectedAt: new Date(0) }]) {
    for (const [expected, options] of cases) {
      await User.deleteMany({});
      fakeOura(options);
      await User.create({ googleId: 'u1', name: 'T', dataSource: 'whoop', whoopRefreshToken: 'w', ...extra });
      assert.equal((await connect()).result, expected);
      const u = await load();
      assert.equal(u.dataSource, 'whoop');
      assert.equal(u.whoopRefreshToken, 'w');
      assert.equal(u.ouraRefreshToken, extra.ouraRefreshToken);
      assert.equal(u.ouraLastError, undefined);
    }
  }
  assert.equal((await connect({ error: 'access_denied' })).result, 'error:access_denied');
  assert.equal(await callback({ code: 'x', state: 'a'.repeat(32) }), 'error:expired');
});

test('all four permissions listed, or none listed: connected', async () => {
  for (const scope of [ALL, undefined, '']) {
    await resetTestDb();
    fakeOura({ scope });
    await User.create({ googleId: 'u1', name: 'T', dataSource: 'none' });
    assert.equal((await connect()).result, 'connected');
  }
});

// --- Source Lock -----------------------------------------------------------------

async function lockTo(lockedSource) {
  const c = await Challenge.create({
    name: 'C', scoringMode: 'v2', createdBy: 'u1', startDate: health.todayYmd(daysFromToday(-3)), endDate: health.todayYmd(daysFromToday(20)),
  });
  await ChallengeParticipant.create({ challengeId: String(c._id), userId: 'u1', name: 'T', lockedSource });
  return () => ChallengeParticipant.findOne({ userId: 'u1' }).lean();
}

test('the Source Lock: a single move to Oura from a Legacy Source or none, not from a current source', async () => {
  for (const from of ['fitbit', 'google-fit', 'none']) {
    await resetTestDb();
    await User.create({ googleId: 'u1', name: 'T', dataSource: from });
    const participant = await lockTo(from);
    assert.equal((await connect()).result, 'connected');
    assert.equal((await participant()).lockedSource, 'oura');
  }
  // Now locked to Oura
  await User.updateOne({ googleId: 'u1' }, { $set: { googleHealthRefreshToken: 'g' } });
  assert.equal((await api('PUT', '/user/datasource', { googleId: 'u1', dataSource: 'google-health' })).status, 409);

  for (const from of ['whoop', 'google-health']) {
    await resetTestDb();
    await User.create({ googleId: 'u1', name: 'T', dataSource: from });
    await lockTo(from);
    const refused = await api('POST', '/auth/oura/url', { agreed: true });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /official/);
  }
});

// --- steps -----------------------------------------------------------------------

test('steps go to the day Oura gives; a day it leaves out is missing, a reported 0 is 0', () => {
  assert.deepEqual(oura.parseDailySteps([
    { day: '2026-11-05', steps: 9 }, { day: '2026-11-06', steps: 0 }, { day: '2026-11-08', steps: 7100 }, { day: '2026-11-09' },
  ], '2026-11-06', '2026-11-09'), [
    { date: '2026-11-06', steps: 0 }, { date: '2026-11-07', steps: null }, { date: '2026-11-08', steps: 7100 }, { date: '2026-11-09', steps: null },
  ]);
});

test('a sync follows pages, stores steps and leaves the activity and weight of other sources alone', async () => {
  fakeOura({ days: [{ day: '2026-11-07', steps: 8000 }, { day: '2026-11-09', steps: 4100 }] });
  await FitnessHistory.create({ userId: 'u1', date: at('2026-11-07'), steps: 5000, stepsSource: 'whoop', effortPoints: 30, activitySource: 'whoop', weight: 180, weightSource: 'manual' });
  await health.syncHealthHistory(await connected(), { days: 3, now: NOW });
  const r = await rows();
  assert.equal(r['2026-11-07'].steps, 8000);
  assert.equal(r['2026-11-07'].stepsSource, 'oura');
  assert.equal(r['2026-11-07'].effortPoints, 30);
  assert.equal(r['2026-11-07'].activitySource, 'whoop');
  assert.equal(r['2026-11-07'].weight, 180);
  assert.equal(r['2026-11-08'], undefined, 'no data, not 0 steps');
  assert.equal(r['2026-11-09'].steps, 4100);
  assert.equal((await load()).steps, 4100);
});

test('every request to Oura names the app and nothing personal', async () => {
  await User.create({ googleId: 'u1', name: 'T', dataSource: 'none' });
  await connect();
  await User.updateOne({ googleId: 'u1' }, { $set: expired });
  await health.syncHealthHistory(await load());
  await api('POST', '/auth/oura/disconnect', {});
  assert.ok(['/oauth/token', '/oauth/revoke'].every((p) => calls.some((c) => c.path === p)));
  for (const c of calls) assert.equal(c.headers['User-Agent'], 'FitApp/1.0', c.path);
});

// --- tokens ----------------------------------------------------------------------

test('two syncs at once refresh once, and the new refresh token is saved', async () => {
  fakeOura({ delayMs: 50 });
  await connected(expired);
  const [a, b] = await Promise.all([load(), load()]);
  await Promise.all([health.syncHealthHistory(a, { now: NOW }), health.syncHealthHistory(b, { now: NOW })]);
  assert.equal(tokenCalls().length, 1);
  assert.equal((await load()).ouraRefreshToken, 'refresh-1');
});

test('a sync holding an older copy of the User uses the token another sync has just refreshed', async () => {
  await connected(expired);
  const [a, b] = await Promise.all([load(), load()]);
  await ouraAuth.ensureValidOuraToken(a);
  assert.equal(await ouraAuth.ensureValidOuraToken(b), 'access-1');
  assert.equal(tokenCalls().length, 1);
  b.name = 'Renamed';
  await b.save();
  assert.equal((await load()).ouraRefreshToken, 'refresh-1');
});

test('access ended at Oura asks to reconnect, before the token expires too', async () => {
  fakeOura({ status: () => 401, refreshError: { status: 400, error: 'invalid_grant' } });
  await assert.rejects(health.syncHealthHistory(await connected(), { now: NOW }));
  const { body } = await api('GET', '/user/datasource?googleId=u1');
  assert.equal(body.needsReconnect, true);
  assert.equal(body.ouraMembershipLapsed, false);
});

test('trouble at Oura or a wrong client secret does not ask to reconnect', async () => {
  await connected(expired);
  for (const refreshError of [{ status: 503 }, { status: 401, error: 'invalid_client' }]) {
    fakeOura({ refreshError });
    await assert.rejects(health.syncHealthHistory(await load(), { now: NOW }));
    assert.equal(health.needsReconnect(await load()), false);
  }
});

test('a refresh that finishes after disconnecting does not bring the connection back', async () => {
  fakeOura({ delayMs: 100 });
  const user = await connected(expired);
  const refresh = assert.rejects(ouraAuth.ensureValidOuraToken(user));
  await new Promise((r) => setTimeout(r, 40));
  await User.updateOne({ googleId: 'u1' }, { $unset: { ouraAccessToken: '', ouraRefreshToken: '', ouraConnectedAt: '' } });
  await refresh;
  assert.equal((await load()).ouraRefreshToken, undefined);
});

test('a lapsed Oura Membership is told apart from reconnecting, and clears by itself', async () => {
  fakeOura({ status: () => 403 });
  await assert.rejects(health.syncHealthHistory(await connected(), { now: NOW }), { code: 'membership' });
  let { body } = await api('GET', '/user/datasource?googleId=u1');
  assert.equal(body.ouraMembershipLapsed, true);
  assert.equal(body.needsReconnect, false);
  fakeOura();
  await health.syncHealthHistory(await load(), { now: NOW });
  ({ body } = await api('GET', '/user/datasource?googleId=u1'));
  assert.equal(body.ouraMembershipLapsed, false);
});

// --- disconnecting ---------------------------------------------------------------

test('disconnecting ends access at Oura, keeps the data and falls back to another connection', async () => {
  await connected({ whoopRefreshToken: 'w' });
  await FitnessHistory.create({ userId: 'u1', date: daysFromToday(-1), steps: 5000, stepsSource: 'oura' });
  assert.deepEqual((await api('POST', '/auth/oura/disconnect', {})).body, { dataSource: 'whoop' });
  assert.equal(calls.find((c) => c.path === '/oauth/revoke').query.get('access_token'), 'access-0');
  const u = await load();
  assert.equal(u.ouraAccessToken, undefined);
  assert.equal(u.ouraRefreshToken, undefined);
  assert.ok(u.ouraConsentAt);
  assert.equal(await FitnessHistory.countDocuments({ userId: 'u1' }), 1);
});

test('disconnecting a locked Oura needs confirming, and stays on Oura', async () => {
  await connected({ whoopRefreshToken: 'w' });
  await lockTo('oura');
  assert.equal((await api('POST', '/auth/oura/disconnect', {})).status, 409);
  assert.ok((await load()).ouraRefreshToken);
  assert.deepEqual((await api('POST', '/auth/oura/disconnect', { confirm: true })).body, { dataSource: 'oura' });
  assert.equal(health.needsReconnect(await load()), true);
});
