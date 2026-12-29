// Access and refresh tokens are encrypted in the database and plain in the code (#43).
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const util = require('node:util');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { sign, startApp } = require('./helpers');
const { connectTestDb, resetTestDb, disconnectTestDb } = require('./db');
const User = require('../models/User');
const encryptTokens = require('../scripts/encryptTokens');
const { getHealthSource, needsReconnect } = require('../services/health');
const { morningBackfill } = require('../services/scoring/v2Jobs');
const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const { ensureValidFitbitTokens } = require('../utils/fitbitAuth');
const { ensureValidGoogleTokens } = require('../utils/googleAuth');
const { fetchFitbitSteps, fetchFitbitWeight } = require('../services/fitbitService');

// Written out, not read from the model: a source that forgets to declare its tokens fails here.
const TOKENS = {
  accessToken: 'plain-gf-access', refreshToken: 'plain-gf-refresh',
  fitbitAccessToken: 'plain-fb-access', fitbitRefreshToken: 'plain-fb-refresh',
  googleHealthAccessToken: 'plain-gh-access', googleHealthRefreshToken: 'plain-gh-refresh',
  whoopAccessToken: 'plain-wh-access', whoopRefreshToken: 'plain-wh-refresh',
  ouraAccessToken: 'plain-ou-access', ouraRefreshToken: 'plain-ou-refresh',
};
const FIELDS = Object.keys(TOKENS);
const KEY = process.env.TOKEN_ENCRYPTION_KEY;
const OTHER_KEY = Buffer.alloc(32, 'another key').toString('base64');

const raw = (googleId = 'u1') => User.collection.findOne({ googleId });
const insertRaw = (doc) => User.collection.insertOne({ googleId: 'u1', name: 'A', ...doc });
const pick = (doc) => Object.fromEntries(FIELDS.map((f) => [f, doc[f]]));
const load = (googleId = 'u1') => User.findOne({ googleId });

async function assertStored(expected, googleId = 'u1') {
  const row = await raw(googleId);
  for (const [field, plain] of Object.entries(expected)) {
    assert.match(row[field], /^enc:v1:/, `${field} is encrypted`);
    assert.ok(!JSON.stringify(row).includes(plain), `${field} is unreadable`);
  }
  const user = await load(googleId);
  for (const [field, plain] of Object.entries(expected)) assert.equal(user[field], plain, field);
}

async function captureLogs(fn) {
  const levels = ['log', 'info', 'warn', 'error'];
  const original = levels.map((l) => console[l]);
  let out = '';
  for (const l of levels) console[l] = (...args) => { out += `${util.format(...args)}\n`; };
  try { await fn(); } finally { levels.forEach((l, i) => { console[l] = original[i]; }); }
  return out;
}

const realFetch = global.fetch;
let app;
before(async () => { await connectTestDb(); app = await startApp(); });
after(async () => { await app.close(); await disconnectTestDb(); });
beforeEach(async () => {
  global.fetch = realFetch;
  process.env.TOKEN_ENCRYPTION_KEY = KEY;
  await resetTestDb();
});

const api = (method, url, body) => realFetch(app.base + url, {
  method,
  headers: { Authorization: `Bearer ${sign('u1')}`, 'Content-Type': 'application/json' },
  body: body && JSON.stringify(body),
});

// --- every way of writing ------------------------------------------------------

test('create and save encrypt every token, for every source', async () => {
  await User.create({ googleId: 'u1', name: 'A', ...TOKENS });
  await assertStored(TOKENS);
  const user = await load();
  for (const f of FIELDS) user[f] = `new-${f}`;
  await user.save();
  await assertStored(Object.fromEntries(FIELDS.map((f) => [f, `new-${f}`])));
});

test('update queries and upserts encrypt, with $set, without it and with $setOnInsert', async () => {
  const returned = await User.findOneAndUpdate({ googleId: 'u1' }, { $set: { ...TOKENS } }, { upsert: true, new: true });
  assert.deepEqual(pick(returned), TOKENS);
  await assertStored(TOKENS);
  await User.updateOne({ googleId: 'u1' }, { accessToken: 'plain-2' });
  await assertStored({ ...TOKENS, accessToken: 'plain-2' });
  await User.updateMany({ googleId: 'u2' }, { $setOnInsert: { ...TOKENS } }, { upsert: true });
  await assertStored(TOKENS, 'u2');
});

test('insertMany and bulkWrite encrypt', async () => {
  await User.insertMany([{ googleId: 'u1', ...TOKENS }]);
  await assertStored(TOKENS);
  await User.bulkWrite([
    { updateOne: { filter: { googleId: 'u1' }, update: { $set: { whoopAccessToken: 'plain-2' } } } },
    { insertOne: { document: { googleId: 'u2', ...TOKENS } } },
  ]);
  await assertStored({ ...TOKENS, whoopAccessToken: 'plain-2' });
  await assertStored(TOKENS, 'u2');
});

test('undefined, null and $unset clear a token', async () => {
  await User.create({ googleId: 'u1', ...TOKENS });
  const user = await load();
  user.whoopAccessToken = undefined;
  await user.save();
  await User.updateOne({ googleId: 'u1' }, { $unset: { accessToken: 1 }, $set: { refreshToken: null } });
  const row = await raw();
  assert.ok(!('whoopAccessToken' in row) && !('accessToken' in row));
  assert.equal(row.refreshToken, null);
});

test('the same token is stored differently each time, and only works in its own field', async () => {
  await User.create({ googleId: 'u1', accessToken: 'same', refreshToken: 'same' });
  const row = await raw();
  assert.notEqual(row.accessToken, row.refreshToken);
  await User.collection.updateOne({ googleId: 'u1' }, { $set: { refreshToken: row.accessToken } });
  assert.equal((await load()).refreshToken, undefined);
});

// --- copies never end up encrypted twice -----------------------------------------

test('loading and saving leaves stored tokens alone', async () => {
  await User.create({ googleId: 'u1', ...TOKENS });
  const before = await raw();
  const user = await load();
  user.steps = 5;
  await user.save();
  assert.deepEqual(pick(await raw()), pick(before));
});

test('tokens put back or copied to another User are encrypted once', async () => {
  await User.create({ googleId: 'u1', ...TOKENS });
  const user = await load();
  const previous = pick(user); // as routes/auth.js does around a test read
  for (const f of FIELDS) user[f] = 'plain-other';
  Object.assign(user, previous);
  await user.save();
  await assertStored(TOKENS);

  const lean = await User.findOne({ googleId: 'u1' }).lean();
  await User.create({ ...pick(lean), googleId: 'u2' });
  await assertStored(TOKENS, 'u2');
});

// --- nothing gives a token away ----------------------------------------------------

test('a User turned into an object, JSON or log text has no tokens', async () => {
  const user = await User.create({ googleId: 'u1', name: 'A', ...TOKENS });
  for (const text of [JSON.stringify(user), JSON.stringify({ user }), JSON.stringify(user.toObject()), util.inspect(user, { depth: 9 })]) {
    assert.match(text, /u1/);
    assert.ok(!/plain-|enc:v1:/.test(text), text);
  }
});

test('user endpoints answer without tokens', async () => {
  await User.create({ googleId: 'u1', name: 'A', dataSource: 'none', ...TOKENS });
  const answers = [
    await api('POST', '/api/user/userdata', { googleId: 'u1', name: 'A', weight: 150 }),
    await api('GET', '/api/user/userdata?googleId=u1'),
    await api('GET', '/api/user/datasource?googleId=u1'),
    await api('GET', '/api/user-data/u1'),
    await api('POST', '/api/save-user', { googleId: 'u1', name: 'A', accessToken: 'plain-2', refreshToken: 'plain-3' }),
  ];
  for (const res of answers) {
    const text = await res.text();
    assert.equal(res.status, 200, text);
    assert.ok(!/plain-|enc:v1:/.test(text), text);
  }
  await assertStored({ accessToken: 'plain-2', refreshToken: 'plain-3' });
});

test('save-user refuses tokens that are not plain text, stored ones included', async () => {
  await User.create({ googleId: 'other', accessToken: 'plain-secret' });
  // Someone with a copy of the database must not get the app to decrypt it for them.
  const stolen = (await raw('other')).accessToken;
  for (const accessToken of [stolen, { a: 'plain-x' }, 'line\nbreak']) {
    const res = await api('POST', '/api/save-user', { googleId: 'u1', accessToken });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'Invalid token' });
  }
  assert.equal(await raw(), null);
});

test('failed Fitbit calls keep tokens out of logs and error messages', async () => {
  const user = await User.create({ googleId: 'u1', dataSource: 'fitbit', fitbitAccessToken: 'plain-a', fitbitRefreshToken: 'plain-r', fitbitTokenExpiry: 1 });
  process.env.FITBIT_CLIENT_ID = 'id';
  process.env.FITBIT_CLIENT_SECRET = 'plain-client-secret';
  // Fitbit names the token in its error bodies
  const answer = (status) => async () => new Response(JSON.stringify({ errors: [{ errorType: 'invalid_grant', message: 'Token invalid: plain-r' }] }), { status });
  const messages = [];
  const fails = (promise) => assert.rejects(promise, (err) => { messages.push(err.message); return true; });
  const logs = await captureLogs(async () => {
    global.fetch = answer(400);
    await fails(ensureValidFitbitTokens(user));
    for (const status of [400, 429]) {
      global.fetch = answer(status);
      await fails(fetchFitbitSteps('plain-a', '-', new Date()));
      await fails(fetchFitbitWeight('plain-a', '-', new Date()));
    }
  });
  assert.match(messages.join(), /429/);
  assert.ok(!/plain-/.test(logs + messages.join()), logs + messages.join());
});

test('a failed Google Fit refresh keeps tokens out of logs and error messages', async (t) => {
  const { google } = require('googleapis');
  const user = await User.create({ googleId: 'u1', dataSource: 'google-fit', accessToken: 'plain-a', refreshToken: 'plain-r', tokenExpiry: 1 });
  // The shape of a GaxiosError: the request, tokens included, hangs off the error.
  t.mock.method(google.auth.OAuth2.prototype, 'refreshAccessToken', async () => {
    throw Object.assign(new Error('invalid_grant'), { config: { data: 'refresh_token=plain-r', headers: { Authorization: 'Bearer plain-a' } } });
  });
  let message;
  const logs = await captureLogs(async () => {
    await assert.rejects(ensureValidGoogleTokens(user), (err) => { message = err.message; return true; });
    const res = await api('GET', '/api/auth/refresh-google-fit-token/u1');
    assert.equal(res.status, 401);
  });
  assert.match(message, /re-authenticate/);
  assert.ok(!/plain-/.test(logs + message), logs);
});

test('a failed Google sign-in keeps the request out of the logs', async (t) => {
  const { google } = require('googleapis');
  t.mock.method(google.auth.OAuth2.prototype, 'getToken', async () => {
    throw Object.assign(new Error('invalid_grant'), { config: { data: 'code=plain-code&client_secret=plain-secret' } });
  });
  const logs = await captureLogs(() => realFetch(`${app.base}/api/auth/google/callback?code=plain-code`, { redirect: 'manual' }));
  assert.match(logs, /invalid_grant/);
  assert.ok(!/plain-/.test(logs), logs);
});

// --- plain tokens from before -------------------------------------------------------

test('a plain token still works, and is encrypted when its User is next saved', async () => {
  await insertRaw(TOKENS);
  const user = await load();
  assert.deepEqual(pick(user), TOKENS);
  user.steps = 5;
  await user.save();
  await assertStored(TOKENS);
});

test('saving a User does not bring back a plain token that was refreshed meanwhile', async () => {
  await insertRaw({ whoopRefreshToken: 'plain-old' });
  const stale = await load();
  await User.updateOne({ googleId: 'u1' }, { $set: { whoopRefreshToken: 'plain-new' } });
  stale.steps = 5;
  await stale.save();
  assert.equal((await load()).whoopRefreshToken, 'plain-new');
});

// --- wrong or lost key --------------------------------------------------------------

test('a token that cannot be decrypted counts as not connected, and reconnecting works', async () => {
  process.env.WHOOP_ENABLED = 'true';
  await User.create({ googleId: 'u1', name: 'A', dataSource: 'whoop', ...TOKENS });
  process.env.TOKEN_ENCRYPTION_KEY = OTHER_KEY;
  const user = await load();
  for (const f of FIELDS) assert.equal(user[f], undefined, f);
  assert.equal(getHealthSource(user), null);
  assert.equal(needsReconnect(user), true);
  const status = await (await api('GET', '/api/user/datasource?googleId=u1')).json();
  assert.equal(status.whoopConnected, false);
  assert.equal(status.needsReconnect, true);

  user.whoopRefreshToken = 'plain-again';
  await user.save();
  assert.equal((await load()).whoopRefreshToken, 'plain-again');
  // The rest is untouched, so the old key would still open it.
  process.env.TOKEN_ENCRYPTION_KEY = KEY;
  assert.equal((await load()).accessToken, TOKENS.accessToken);
});

test('one User with a damaged token does not stop the morning sync', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const c = await Challenge.create({ name: 'v2', scoringMode: 'v2', startDate: today, endDate: today, challengeCode: 'C1' });
  for (const googleId of ['bad', 'good']) {
    await User.create({ googleId, name: googleId, dataSource: 'google-fit', accessToken: `plain-${googleId}` });
    await ChallengeParticipant.create({ challengeId: c._id.toString(), userId: googleId });
  }
  await User.collection.updateOne({ googleId: 'bad' }, { $set: { accessToken: 'enc:v1:AAAA' } });
  const synced = [];
  const summary = await morningBackfill({ deps: { syncGoogleFit: async (u) => synced.push(u.accessToken) } });
  assert.deepEqual(synced, ['plain-good']);
  assert.equal(summary.failed, 0);
  assert.equal(summary.skipped, 1);
});

// --- the key ---------------------------------------------------------------------------

const BAD_KEYS = { missing: undefined, empty: '', 'too short': Buffer.alloc(16, 1).toString('base64'), 'not base64': 'plain-not-a-key'.repeat(3) };

test('the backend refuses to start without a valid key, says how to make one and does not print it', () => {
  for (const [name, value] of Object.entries(BAD_KEYS)) {
    const env = { ...process.env, TOKEN_ENCRYPTION_KEY: value, NODE_ENV: 'development', MONGO_URI: 'mongodb://127.0.0.1:9/none_test' };
    if (value === undefined) delete env.TOKEN_ENCRYPTION_KEY;
    const run = spawnSync(process.execPath, ['index.js'], { cwd: path.join(__dirname, '..'), env, encoding: 'utf8', timeout: 30000 });
    const out = run.stdout + run.stderr;
    assert.equal(run.status, 1, name);
    assert.match(out, /TOKEN_ENCRYPTION_KEY/, name);
    assert.match(out, /openssl rand -base64 32/, name);
    if (value) assert.ok(!out.includes(value), name);
  }
});

test('without a key, a User can be read and saved but its tokens cannot be used', async () => {
  await User.create({ googleId: 'u1', name: 'A', accessToken: 'plain-a' });
  await insertRaw({ googleId: 'u2', accessToken: 'plain-b' });
  delete process.env.TOKEN_ENCRYPTION_KEY;
  for (const id of ['u1', 'u2']) {
    const user = await load(id);
    user.steps = 5;
    await user.save();
    assert.equal((await raw(id)).steps, 5);
  }
  // Not "not connected": that would hide a script started without the key.
  for (const id of ['u1', 'u2']) {
    const user = await load(id);
    assert.throws(() => user.accessToken, /TOKEN_ENCRYPTION_KEY/);
    user.accessToken = 'plain-c';
    await assert.rejects(user.save());
    assert.notEqual((await raw(id)).accessToken, 'plain-c');
  }
});

// --- migration -------------------------------------------------------------------------

const migrate = async (opts) => {
  const lines = [];
  const result = await encryptTokens({ ...opts, log: (l) => lines.push(l) });
  return { ...result, text: lines.join('\n') };
};

test('migration: the dry run counts and changes nothing, --apply encrypts, twice is harmless', async () => {
  await insertRaw(TOKENS);
  await insertRaw({ googleId: 'u2', accessToken: '', refreshToken: null, whoopAccessToken: 'plain-2', steps: 7 });
  await User.create({ googleId: 'u3', ...TOKENS });
  const before = [await raw(), await raw('u2'), await raw('u3')];

  const dry = await migrate();
  assert.deepEqual([dry.users, dry.plain, dry.encrypted], [2, 11, 0]);
  assert.match(dry.text, /Dry run/);
  assert.deepEqual([await raw(), await raw('u2'), await raw('u3')], before);

  const run = await migrate({ apply: true });
  assert.deepEqual([run.users, run.plain, run.encrypted], [2, 11, 11]);
  for (const text of [dry.text, run.text]) assert.ok(!/plain-|enc:|u1|u2/.test(text), text);
  await assertStored(TOKENS);
  await assertStored({ whoopAccessToken: 'plain-2' }, 'u2');
  assert.deepEqual({ ...(await raw('u2')), whoopAccessToken: 0 }, { ...before[1], whoopAccessToken: 0 });
  assert.deepEqual(await raw('u3'), before[2]);

  const after = await raw();
  assert.deepEqual((await migrate({ apply: true })).plain, 0);
  assert.deepEqual(await raw(), after);
});

test('migration: a token refreshed or removed meanwhile is left alone', async (t) => {
  await insertRaw({ accessToken: 'plain-old', refreshToken: 'plain-gone', whoopAccessToken: 'plain-same' });
  const realUpdate = User.collection.updateOne.bind(User.collection);
  let raced = false;
  t.mock.method(User.collection, 'updateOne', async (...args) => {
    if (!raced) {
      raced = true;
      await realUpdate({ googleId: 'u1' }, { $set: { accessToken: 'plain-new' }, $unset: { refreshToken: 1 } });
    }
    return realUpdate(...args);
  });
  const run = await migrate({ apply: true });
  assert.deepEqual([run.plain, run.encrypted], [3, 1]);
  const user = await load();
  assert.equal(user.accessToken, 'plain-new');
  assert.equal(user.refreshToken, undefined);
  assert.equal(user.whoopAccessToken, 'plain-same');
});

test('migration: counts tokens this key cannot open, and needs a valid key', async () => {
  await User.create({ googleId: 'u1', accessToken: 'plain-a' });
  process.env.TOKEN_ENCRYPTION_KEY = OTHER_KEY;
  assert.equal((await migrate()).unreadable, 1);
  delete process.env.TOKEN_ENCRYPTION_KEY;
  await assert.rejects(migrate(), /TOKEN_ENCRYPTION_KEY/);
});
