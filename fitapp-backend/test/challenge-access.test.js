// Who can reach challenge data. alice runs the Challenge, bob is another
// Participant, mallory is signed in but not in it. See docs/adr/0004.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { sign, startApp } = require('./helpers');
const { connectTestDb, resetTestDb, disconnectTestDb, daysFromToday, ymd } = require('./db');
const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const ChatMessage = require('../models/ChatMessage');
const User = require('../models/User');

const CODE = 'FIT12345';
let app;
let c; // the Challenge
let id;

before(async () => { await connectTestDb(); app = await startApp(); });
after(async () => { await app.close(); await disconnectTestDb(); });
beforeEach(async () => {
  await resetTestDb();
  await User.create(['alice', 'bob', 'mallory'].map((u) => ({ googleId: u, name: u, email: `${u}@example.com`, weight: 200, steps: 1 })));
  c = await Challenge.create({
    name: 'Private', startDate: ymd(daysFromToday(-3)), endDate: ymd(daysFromToday(10)), stepGoal: 10000,
    weighInDay: 'monday', challengeCode: CODE, admin: 'alice', creatorEmail: 'alice@example.com',
    participants: ['alice@example.com', 'bob@example.com'],
  });
  id = c._id.toString();
  await ChallengeParticipant.create(['alice', 'bob'].map((userId) => ({ challengeId: id, userId, startingWeight: 200, lastWeight: 200 })));
});

const BOT = Symbol('bot');
const call = async (who, method, path, body) => {
  const headers = { 'Content-Type': 'application/json' };
  if (who === BOT) headers['x-bot-secret'] = process.env.BOT_PASSWORD;
  else if (who) headers.Authorization = `Bearer ${sign(who)}`;
  const res = await fetch(app.base + path.replace(':id', id), { method, headers, body: body && JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* sendStatus replies in plain text */ }
  return { status: res.status, json, text };
};

// Expected status for [signed out, mallory (non-Participant), bob (a different Participant), bot].
// Paths about one person name alice. null = tested separately below.
const ROUTES = [
  ['GET', '/api/challenge/:id', [401, 403, 200, 403]],
  ['PUT', '/api/challenge/:id', [401, 403, 403, 403], { name: 'Hacked', userGoogleId: 'alice' }],
  ['PUT', '/api/challenge/:id', [401, 403, 403, 403], { _delete: true, userGoogleId: 'alice' }],
  ['POST', '/api/challenge/:id/photo', [401, 403, 403, 403]],
  ['PUT', '/api/challenge/:id/photo', [401, 403, 403, 403]],
  ['DELETE', '/api/challenge/:id/photo', [401, 403, 403, 403]],
  ['GET', '/api/challenge/:id/participant/alice', [401, 403, 200, 403]],
  ['PUT', '/api/challenge/:id/participant/alice/weight', [401, 403, 403, 403], { weight: 150 }],
  ['GET', '/api/challenge/:id/participant/alice/fitness-history', [401, 403, 403, 403]],
  ['GET', `/api/challenge/code/${CODE}`, [401, 200, 200, 403]],
  ['POST', '/api/challenge', [401, null, null, 403], { name: 'x' }],
  ['GET', '/api/leaderboard/:id', [401, 403, 200, 200]],
  ['POST', '/api/leaderboard/:id/participants', [401, 403, 403, 403], { userId: 'alice', email: 'alice@example.com', name: 'alice' }],
  ['DELETE', '/api/leaderboard/:id/participants/alice', [401, 403, 403, 403]],
  ['POST', '/api/update-participant/:id/alice', [401, 403, 403, 403]],
  ['GET', '/api/chat/:id/messages', [401, 403, 200, 200]],
  ['POST', '/api/chat/:id/messages', [401, 403, 201, 201], { sender: 'Bot', message: 'hi' }],
  ['GET', '/api/user-challenges/alice', [401, 403, 403, 403]],
  ['GET', '/api/user-rank/alice', [401, 403, 403, 403]],
  ['GET', '/api/user-data/alice', [401, 403, 403, 403]],
  ['GET', '/api/sync-google-fit/alice', [401, 403, 403, 403]],
  ['GET', '/api/user/userdata?googleId=alice', [401, 403, 403, 200]],
  ['GET', '/api/user/datasource?googleId=alice', [401, 403, 403, 200]],
  ['GET', '/api/user/fitness-history/alice', [401, 403, 403, 200]],
  ['PUT', '/api/user/profile', [401, 403, 403, 200], { googleId: 'alice', name: 'alice' }],
];

for (const [method, path, expected, body] of ROUTES) {
  test(`${method} ${path}${body?._delete ? ' (delete)' : ''} checks who is asking`, async () => {
    for (const [i, who] of [null, 'mallory', 'bob', BOT].entries()) {
      if (expected[i] === null) continue;
      const res = await call(who, method, path, body);
      assert.equal(res.status, expected[i], `${String(who)} got ${res.status}: ${res.text}`);
    }
    const alice = await ChallengeParticipant.findOne({ challengeId: id, userId: 'alice' });
    assert.equal(alice.lastWeight, 200);
    assert.equal((await Challenge.findById(id)).name, 'Private');
  });
}

test('the public list and the routes that skipped the code are gone', async () => {
  for (const [method, path] of [
    ['GET', '/api/challenge'],
    ['GET', '/api/challenge/user/alice@example.com'],
    ['POST', '/api/challenge/join/:id'],
    ['POST', '/api/chat/:id/welcome/mallory'],
  ]) {
    assert.equal((await call('mallory', method, path, method === 'POST' ? {} : undefined)).status, 404, path);
  }
  assert.equal((await call(null, 'GET', '/api/challenge')).status, 401);
});

test('an unknown or malformed challenge ID is a 404', async () => {
  for (const bad of ['0123456789abcdef01234567', 'undefined']) {
    assert.equal((await call('bob', 'GET', `/api/challenge/${bad}`)).status, 404);
    assert.equal((await call('bob', 'GET', `/api/leaderboard/${bad}`)).status, 404);
  }
});

test('looking a challenge up by code returns only what the join screen needs', async () => {
  const { json } = await call('mallory', 'GET', `/api/challenge/code/${CODE}`);
  assert.deepEqual(json, { _id: id, name: 'Private', startDate: c.startDate, weighInDay: 'monday', scoringMode: 'classic' });
});

test('joining needs the right code and always joins the signed-in User', async () => {
  const join = (body) => call('mallory', 'POST', '/api/leaderboard/:id/participants', body);
  for (const challengeCode of [undefined, '', 'WRONG', { $ne: null }]) {
    assert.equal((await join({ challengeCode })).status, 403);
  }
  const res = await join({ challengeCode: CODE, startingWeight: 180, userId: 'victim', email: 'victim@example.com', name: 'Victim' });
  assert.equal(res.status, 201);
  assert.equal(res.json.participant.userId, 'mallory');
  assert.equal(res.json.challenge._id, id);
  assert.equal(await User.findOne({ googleId: 'victim' }), null);
  assert.ok((await Challenge.findById(id)).participants.includes('mallory@example.com'));
  assert.equal((await ChallengeParticipant.findOne({ challengeId: id, userId: 'mallory' })).lastWeight, 180);
  assert.equal((await call('mallory', 'GET', '/api/leaderboard/:id')).status, 200);

  const again = await join({ challengeCode: CODE });
  assert.equal(again.status, 400);
  assert.equal(again.json.challenge._id, id);
});

test('leaving removes only yourself, and closes the challenge to you', async () => {
  assert.equal((await call('bob', 'DELETE', '/api/leaderboard/:id/participants/bob')).status, 200);
  assert.equal((await call('bob', 'GET', '/api/leaderboard/:id')).status, 403);
  assert.equal((await call('bob', 'POST', '/api/update-participant/:id/bob')).status, 403);
  assert.deepEqual((await call('bob', 'GET', '/api/user-challenges/bob')).json, []);
  assert.equal(await ChallengeParticipant.countDocuments({ challengeId: id }), 1);
});

test('a User can update their own weight and participation', async () => {
  assert.equal((await call('bob', 'PUT', '/api/challenge/:id/participant/bob/weight', { weight: 195 })).status, 200);
  assert.equal((await call('bob', 'POST', '/api/update-participant/:id/bob')).status, 200);
  assert.equal((await call('mallory', 'PUT', '/api/challenge/:id/participant/mallory/weight', { weight: 195 })).status, 403);
  assert.equal((await ChallengeParticipant.findOne({ challengeId: id, userId: 'bob' })).lastWeight, 195);
});

test('creating a challenge makes the signed-in User its Challenge Admin and first Participant', async () => {
  const { status, json } = await call('mallory', 'POST', '/api/challenge', {
    name: 'Mine', startDate: ymd(daysFromToday(1)), endDate: ymd(daysFromToday(9)), stepGoal: 5000, isPublic: true,
    userGoogleId: 'alice', creatorEmail: 'alice@example.com', userName: 'Alice',
  });
  assert.equal(status, 200);
  assert.equal(json.challenge.admin, 'mallory');
  assert.equal(json.challenge.creatorEmail, 'mallory@example.com');
  assert.equal(json.challenge.isPublic, undefined);
  const rows = await ChallengeParticipant.find({ challengeId: json.challenge._id });
  assert.deepEqual(rows.map((r) => r.userId), ['mallory']);
  assert.equal((await User.findOne({ googleId: 'alice' })).name, 'alice');
});

test('the Challenge Admin can edit settings but not who is in or in charge', async () => {
  const res = await call('alice', 'PUT', '/api/challenge/:id', { name: 'Renamed', admin: 'bob', participants: [], challengeCode: 'X' });
  assert.equal(res.status, 200);
  const saved = await Challenge.findById(id);
  assert.equal(saved.name, 'Renamed');
  assert.equal(saved.admin, 'alice');
  assert.equal(saved.participants.length, 2);
  assert.equal(saved.challengeCode, CODE);
});

test('the Challenge Admin can delete the challenge with its participants and chat', async () => {
  await ChatMessage.create({ challengeId: id, sender: 'bob', message: 'hi' });
  const res = await call('alice', 'PUT', '/api/challenge/:id', { _delete: true });
  assert.equal(res.status, 200);
  assert.equal(res.json.deleted, true);
  assert.equal(await Challenge.countDocuments({}), 0);
  assert.equal(await ChallengeParticipant.countDocuments({}), 0);
  assert.equal(await ChatMessage.countDocuments({}), 0);
});

test('the creator runs an old challenge that has no admin stored', async () => {
  await Challenge.updateOne({ _id: id }, { $unset: { admin: 1 } });
  assert.equal((await call('bob', 'PUT', '/api/challenge/:id', { name: 'No' })).status, 403);
  assert.equal((await call('alice', 'PUT', '/api/challenge/:id', { name: 'Yes' })).status, 200);
});

test('a chat message is always from the signed-in User, never the bot or someone else', async () => {
  const { status, json } = await call('bob', 'POST', '/api/chat/:id/messages', {
    message: 'I won', sender: 'alice', userId: 'alice', isBot: true, isSystem: true, messageType: 'winnerCard', cardData: { x: 1 },
  });
  assert.equal(status, 201);
  assert.deepEqual([json.sender, json.userId, json.isBot, json.isSystem, json.messageType, json.cardData], ['bob', 'bob', false, false, 'text', undefined]);
});

test('changing your stored email cannot get you into a challenge', async () => {
  const spoof = { googleId: 'mallory', name: 'mallory', email: 'bob@example.com' };
  await call('mallory', 'POST', '/api/save-user', spoof);
  await call('mallory', 'POST', '/api/user/userdata', spoof);
  assert.equal((await User.findOne({ googleId: 'mallory' })).email, 'mallory@example.com');
  assert.deepEqual((await call('mallory', 'GET', '/api/user-challenges/mallory')).json, []);
  assert.equal((await call('mallory', 'GET', '/api/leaderboard/:id')).status, 403);
});

test('sync-step-points only syncs the signed-in User', async () => {
  assert.equal((await call(null, 'POST', '/api/sync-step-points', {})).status, 401);
  for (const body of [{}, { userId: 'alice' }]) {
    const { json } = await call('mallory', 'POST', '/api/sync-step-points', body);
    assert.ok(!JSON.stringify(json).includes('alice'), 'nobody else is in the response');
  }
});

test('a device can only be subscribed to your own notifications', async () => {
  const PushSubscription = require('../models/PushSubscription');
  const body = { userId: 'bob', subscription: { endpoint: 'https://push.example.com/1', keys: { p256dh: 'k', auth: 'a' } } };
  assert.equal((await call(null, 'POST', '/api/push/subscribe', body)).status, 401);
  const res = await call('mallory', 'POST', '/api/push/subscribe', body);
  assert.ok(res.status < 300, res.text);
  assert.deepEqual((await PushSubscription.find({})).map((s) => s.userId), ['mallory']);
  await call('bob', 'POST', '/api/push/unsubscribe', { userId: 'mallory', endpoint: body.subscription.endpoint });
  assert.equal(await PushSubscription.countDocuments({ userId: 'mallory' }), 1);
});


// Passing the Challenge Admin role on.
const transfer = (who, userId) => call(who, 'POST', '/api/challenge/:id/transfer-admin', { userId });
const leave = (who) => call(who, 'DELETE', `/api/leaderboard/:id/participants/${who}`);
const adminNow = async () => (await Challenge.findById(id)).admin;

test('only the Challenge Admin can pass the role on', async () => {
  for (const [who, status] of [[null, 401], ['mallory', 403], ['bob', 403], [BOT, 403]]) {
    const res = await call(who, 'POST', '/api/challenge/:id/transfer-admin', { userId: 'bob', userGoogleId: 'alice', admin: 'alice' });
    assert.equal(res.status, status, `${String(who)}: ${res.text}`);
  }
  assert.equal(await adminNow(), 'alice');
});

test('the role only goes to another current Participant of the same Challenge', async () => {
  const other = await Challenge.create({ name: 'Other', admin: 'mallory', challengeCode: 'OTHER' });
  await ChallengeParticipant.create({ challengeId: other._id.toString(), userId: 'mallory' });
  for (const userId of ['mallory', 'nobody', 'alice', '', undefined, { $ne: null }]) {
    assert.equal((await transfer('alice', userId)).status, 400, JSON.stringify(userId));
  }
  assert.equal((await leave('bob')).status, 200);
  assert.equal((await transfer('alice', 'bob')).status, 400);
  assert.equal(await adminNow(), 'alice');
});

test('the Challenge Admin cannot leave until the role is passed on, and then loses its rights', async () => {
  assert.equal((await leave('alice')).status, 403);
  assert.ok(await ChallengeParticipant.exists({ challengeId: id, userId: 'alice' }));
  assert.ok((await Challenge.findById(id)).participants.includes('alice@example.com'));

  const res = await transfer('alice', 'bob');
  assert.equal(res.status, 200);
  assert.equal(res.json.challenge.admin, 'bob');

  // alice created the Challenge, but that gives no rights any more.
  assert.equal((await call('alice', 'PUT', '/api/challenge/:id', { name: 'Mine' })).status, 403);
  assert.equal((await call('alice', 'PUT', '/api/challenge/:id', { _delete: true })).status, 403);
  assert.equal((await transfer('alice', 'alice')).status, 403);
  assert.equal((await leave('bob')).status, 403);
  assert.equal((await leave('alice')).status, 200);
  assert.deepEqual((await call('alice', 'GET', '/api/user-challenges/alice')).json, []);
  assert.equal((await call('bob', 'PUT', '/api/challenge/:id', { name: 'Bobs' })).status, 200);
});

test('an old challenge with no admin stored can be handed over by its creator, who cannot leave first', async () => {
  for (const missing of [{ $unset: { admin: 1 } }, { $set: { admin: null } }, { $set: { admin: '' } }]) {
    await Challenge.updateOne({ _id: id }, missing);
    assert.equal((await leave('alice')).status, 403);
    assert.equal((await transfer('bob', 'bob')).status, 403);
    assert.equal((await transfer('alice', 'bob')).status, 200);
    assert.equal(await adminNow(), 'bob');
    assert.equal((await call('alice', 'PUT', '/api/challenge/:id', { name: 'Mine' })).status, 403);
  }
});

test('two transfers at once: one wins and the other is refused', async () => {
  await ChallengeParticipant.create({ challengeId: id, userId: 'mallory' });
  for (let i = 0; i < 10; i++) {
    await Challenge.updateOne({ _id: id }, { admin: 'alice' });
    const results = await Promise.all([transfer('alice', 'bob'), transfer('alice', 'mallory')]);
    const statuses = results.map((r) => r.status);
    assert.equal(statuses.filter((s) => s === 200).length, 1, String(statuses));
    assert.ok([403, 409].includes(statuses.find((s) => s !== 200)), String(statuses));
    assert.equal(await adminNow(), ['bob', 'mallory'][statuses.indexOf(200)]);
  }
});

test('if the new Challenge Admin leaves at the same moment, the admin is still a Participant', async () => {
  for (let i = 0; i < 25; i++) {
    await Challenge.updateOne({ _id: id }, { admin: 'alice', participants: ['alice@example.com', 'bob@example.com'] });
    await ChallengeParticipant.updateOne({ challengeId: id, userId: 'bob' }, {}, { upsert: true });
    const [t, l] = await Promise.all([transfer('alice', 'bob'), leave('bob')]);
    const outcome = `transfer ${t.status}, leave ${l.status}`;
    assert.ok(['transfer 200, leave 403', 'transfer 400, leave 200'].includes(outcome), outcome);
    assert.ok(await ChallengeParticipant.exists({ challengeId: id, userId: await adminNow() }), outcome);
  }
});
