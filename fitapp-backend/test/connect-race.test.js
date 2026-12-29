// Two Data Sources connected at the same time by someone who may move only once: a
// Participant in a Points v2 Challenge who has no source yet (docs/adr/0002).
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { sign, startApp } = require('./helpers');
const { syncsDone, connectTestDb, resetTestDb, disconnectTestDb, daysFromToday, ymd } = require('./db');
const { fakeOura, restoreFetch, json } = require('./fakeOura');
const { GOOGLE_HEALTH_SCOPES, WHOOP_SCOPES } = require('../config/healthSources');
const User = require('../models/User');
const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');

let app;
let oura;
let onTestRead; // called with the source whose connection is being tested, before it answers

// Oura from fakeOura.js, with a made-up WHOOP and Google Health in front of it.
function fakeSources() {
  oura = fakeOura();
  oura.answers.workout = async () => { await onTestRead('oura'); return json(200, { data: [] }); };
  const next = global.fetch;
  global.fetch = async (input, opts) => {
    const { hostname, pathname } = new URL(String(input));
    if (!/whoop\.com$|googleapis\.com$/.test(hostname)) return next(input, opts);
    const [source, scopes] = hostname.endsWith('whoop.com') ? ['whoop', WHOOP_SCOPES] : ['google-health', GOOGLE_HEALTH_SCOPES];
    if (/token$/.test(pathname)) return json(200, { access_token: `${source}-access`, refresh_token: `${source}-refresh`, expires_in: 3600, scope: scopes.join(' ') });
    if (/profile\/basic$|steps\/dataPoints:dailyRollUp$/.test(pathname)) await onTestRead(source);
    return json(200, {});
  };
}

before(async () => {
  Object.assign(process.env, {
    GOOGLE_HEALTH_ENABLED: 'true', WHOOP_ENABLED: 'true', OURA_ENABLED: 'true',
    WHOOP_CLIENT_ID: 'w', WHOOP_CLIENT_SECRET: 'w', OURA_CLIENT_ID: 'oura-client', OURA_CLIENT_SECRET: 'oura-secret',
    GOOGLE_REDIRECT_URI: 'https://fitappdevbackend.herringm.com/api/auth/google/callback',
  });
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
  fakeSources();
  onTestRead = async () => {};
  await User.create({ googleId: 'u1', name: 'A', dataSource: 'none' });
  const c = await Challenge.create({ name: 'Autumn', scoringMode: 'v2', startDate: ymd(daysFromToday(-10)), endDate: ymd(daysFromToday(20)), stepGoal: 10000 });
  await ChallengeParticipant.create({ challengeId: String(c._id), userId: 'u1' });
});
afterEach(async () => {
  await syncsDone();
  assert.deepEqual(oura.problems, []);
});

const REFRESH_TOKEN = { whoop: 'whoopRefreshToken', oura: 'ouraRefreshToken', 'google-health': 'googleHealthRefreshToken' };
const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${sign('u1')}` };

// Opens the source's own page. Returns what happens when the User agrees there.
async function open(source) {
  const res = await fetch(`${app.base}/api/auth/${source}/url`, source === 'oura' ? { method: 'POST', headers, body: '{"agreed":true}' } : { headers });
  assert.equal(res.status, 200, source);
  const state = new URL((await res.json()).url).searchParams.get('state');
  return async () => {
    const back = await fetch(`${app.base}/api/auth/${source}/callback?${new URLSearchParams({ code: 'good-code', state })}`, { redirect: 'manual' });
    const params = new URL(back.headers.get('location')).searchParams;
    return params.get('reason') || [...params.values()][0];
  };
}
async function assertMovedTo(source) {
  const user = await User.findOne({ googleId: 'u1' });
  const { lockedSource } = await ChallengeParticipant.findOne({ userId: 'u1' });
  assert.deepEqual([user.dataSource, lockedSource], [source, source]);
  for (const [other, field] of Object.entries(REFRESH_TOKEN)) assert.equal(Boolean(user[field]), other === source, field);
}

const SOURCES = Object.keys(REFRESH_TOKEN);
for (const slow of SOURCES) {
  for (const quick of SOURCES.filter((s) => s !== slow)) {
    test(`${quick} connected while ${slow} was still being tested: ${slow} is refused`, async () => {
      const agreeSlow = await open(slow);
      const agreeQuick = await open(quick);
      let quickResult;
      onTestRead = async (source) => {
        if (source === slow && !quickResult) quickResult = await agreeQuick();
      };
      assert.equal(await agreeSlow(), 'locked');
      assert.equal(quickResult, 'connected');
      await assertMovedTo(quick);
      if (slow === 'oura') assert.equal(oura.of('revoke').length, 1, 'access we don\'t keep is ended');
    });
  }
}

test('all three finishing at the same moment: one wins, with its lock', async () => {
  const agree = [];
  for (const source of SOURCES) agree.push(await open(source));
  let waiting = 0;
  let release;
  const all = new Promise((resolve) => { release = resolve; });
  onTestRead = () => { if (++waiting === SOURCES.length) release(); return all; };
  const results = await Promise.all(agree.map((a) => a()));
  assert.deepEqual([...results].sort(), ['connected', 'locked', 'locked']);
  await assertMovedTo(SOURCES[results.indexOf('connected')]);
});
