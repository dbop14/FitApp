// Challenge Codes are the only way into a Challenge, so guessing them is limited:
// 10 wrong codes in 15 minutes per User.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { sign, startApp } = require('./helpers');
const { connectTestDb, resetTestDb, disconnectTestDb, daysFromToday, ymd } = require('./db');
const Challenge = require('../models/Challenge');
const User = require('../models/User');

const CODE = 'FIT12345';
let app;
let id;

before(async () => { await connectTestDb(); app = await startApp(); });
after(async () => { await app.close(); await disconnectTestDb(); });
beforeEach(async () => {
  await resetTestDb();
  const c = await Challenge.create({
    name: 'Private', startDate: ymd(daysFromToday(-3)), endDate: ymd(daysFromToday(10)), stepGoal: 10000,
    weighInDay: 'monday', challengeCode: CODE, admin: 'alice',
  });
  id = c._id.toString();
});

// Each test uses its own User, because the limit is remembered between tests.
const newUser = (googleId) => User.create({ googleId, name: googleId, email: `${googleId}@example.com` });
const request = (who, method, path, body) => fetch(app.base + path, {
  method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sign(who)}` }, body: body && JSON.stringify(body),
});
const lookUp = async (who, code) => (await request(who, 'GET', `/api/challenge/code/${code}`)).status;
const join = async (who, challengeCode) => (await request(who, 'POST', `/api/leaderboard/${id}/participants`, { challengeCode })).status;

test('after 10 wrong codes, even the right code is refused', async () => {
  await newUser('guesser');
  for (let i = 0; i < 10; i++) assert.equal(await lookUp('guesser', `FIT0000${i}`), 404);
  assert.equal(await lookUp('guesser', CODE), 429);
});

test('looking up and joining share the limit', async () => {
  await newUser('switcher');
  for (let i = 0; i < 5; i++) assert.equal(await lookUp('switcher', `FIT0000${i}`), 404);
  for (let i = 5; i < 10; i++) assert.equal(await join('switcher', `FIT0000${i}`), 403);
  assert.equal(await join('switcher', CODE), 429);
  assert.equal(await lookUp('switcher', CODE), 429);
});

test('right codes never count, and one User reaching the limit does not affect another', async () => {
  await newUser('regular');
  for (let i = 0; i < 12; i++) assert.equal(await lookUp('regular', CODE), 200);
  for (let i = 0; i < 10; i++) await lookUp('blocked', `FIT0000${i}`);
  assert.equal(await lookUp('blocked', CODE), 429);
  assert.equal(await join('regular', CODE), 201);
});

test('wrong codes stop counting after 15 minutes', async (t) => {
  await newUser('patient');
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  for (let i = 0; i < 10; i++) await lookUp('patient', `FIT0000${i}`);
  t.mock.timers.setTime(start + 14 * 60 * 1000);
  assert.equal(await lookUp('patient', CODE), 429);
  t.mock.timers.setTime(start + 15 * 60 * 1000 + 1000);
  assert.equal(await lookUp('patient', CODE), 200);
});

test('guessing many codes at once does not get around the limit', async () => {
  await newUser('burst');
  const results = await Promise.all(Array.from({ length: 40 }, (_, i) => lookUp('burst', `FIT000${10 + i}`)));
  assert.equal(results.filter((status) => status === 404).length, 10);
  assert.equal(results.filter((status) => status === 429).length, 30);
});
