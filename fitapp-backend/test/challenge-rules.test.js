// Once a Challenge has started its rules are fixed.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { sign, startApp } = require('./helpers');
const { connectTestDb, resetTestDb, disconnectTestDb, daysFromToday, ymd } = require('./db');
const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const User = require('../models/User');

const day = (n) => ymd(daysFromToday(n));
let app;
let id;

before(async () => { await connectTestDb(); app = await startApp(); });
after(async () => { await app.close(); await disconnectTestDb(); });
beforeEach(async () => {
  await resetTestDb();
  await User.create({ googleId: 'alice', name: 'alice', email: 'alice@example.com', dataSource: 'whoop' });
});

async function seed(startsIn, over = {}) {
  const c = await Challenge.create({
    name: 'C', startDate: `${day(startsIn)}T08:00:00`, endDate: `${day(startsIn + 10)}T20:00:00`, stepGoal: 8000,
    weighInDay: 'monday', botName: 'Bot', admin: 'alice', participants: ['alice@example.com'], ...over,
  });
  id = c._id.toString();
  await ChallengeParticipant.create({ challengeId: id, userId: 'alice' });
}
async function call(method, body) {
  const res = await fetch(`${app.base}/api/challenge/${id}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sign('alice')}` }, body: body && JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}
const saved = () => Challenge.findById(id).lean();

for (const [when, startsIn] of [['on its first day', 0], ['while running', -3]]) {
  test(`${when}, the step goal, start date, Weigh-in Day and Scoring Mode are fixed`, async () => {
    await seed(startsIn);
    const before = await saved();
    for (const change of [
      { stepGoal: 5000 }, { startDate: day(startsIn - 1) }, { startDate: day(startsIn + 1) }, { startDate: '' }, { stepGoal: null },
      { weighInDay: 'tuesday' }, { scoringMode: 'v2' },
    ]) {
      const res = await call('PUT', { name: 'Sneaky', ...change });
      assert.equal(res.status, 409, JSON.stringify(change));
      assert.ok(res.json.error);
    }
    assert.deepEqual(await saved(), before); // the name sent along was not saved either
  });
}

test('while running, the end date can move later but not earlier', async () => {
  await seed(-3);
  const before = await saved();
  for (const endDate of [day(6), day(0), day(-1)]) assert.equal((await call('PUT', { endDate })).status, 409, endDate);
  for (const endDate of ['', null, 'soon']) assert.equal((await call('PUT', { endDate })).status, 400, String(endDate));
  assert.deepEqual(await saved(), before);
  assert.equal((await call('PUT', { endDate: `${day(8)}T20:00:00` })).status, 200);
  assert.equal((await saved()).endDate, `${day(8)}T20:00:00`);
});

test('while running, the name and bot name can change, and unchanged rules may be sent along', async () => {
  await seed(-3);
  const { startDate, endDate } = await saved();
  const res = await call('PUT', {
    name: 'New', botName: 'Newbot', startDate: startDate.slice(0, 10), endDate: endDate.slice(0, 10), stepGoal: '8000', weighInDay: 'Monday', scoringMode: 'classic',
  });
  assert.equal(res.status, 200);
  const c = await saved();
  assert.deepEqual([c.name, c.botName, c.startDate, c.endDate, c.weighInDay], ['New', 'Newbot', startDate, endDate, 'monday']);
});

test('before it starts, everything can change', async () => {
  await seed(1);
  const edit = { name: 'N', botName: 'B', startDate: day(2), endDate: day(4), stepGoal: 5000, weighInDay: 'friday', scoringMode: 'v2' };
  assert.equal((await call('PUT', edit)).status, 200);
  const c = await saved();
  for (const [field, value] of Object.entries(edit)) assert.equal(c[field], value, field);
});

test('before it starts, invalid rules are refused', async () => {
  await seed(1);
  const before = await saved();
  for (const change of [
    { startDate: 'soon' }, { endDate: day(0) }, { startDate: day(20) }, { stepGoal: 0 }, { stepGoal: 'many' },
    { weighInDay: 'someday' }, { scoringMode: 'v3' },
  ]) assert.equal((await call('PUT', change)).status, 400, JSON.stringify(change));
  assert.deepEqual(await saved(), before);
});

test('changing the Scoring Mode before the start moves the Participants with it', async () => {
  await seed(1);
  await call('PUT', { scoringMode: 'v2' });
  let p = await ChallengeParticipant.findOne({ challengeId: id }).lean();
  assert.deepEqual([p.scoringMode, p.lockedSource], ['v2', 'whoop']);
  await call('PUT', { scoringMode: 'classic' });
  p = await ChallengeParticipant.findOne({ challengeId: id }).lean();
  assert.deepEqual([p.scoringMode, p.lockedSource], [undefined, undefined]);
});

test('the edit screen is told which fields are fixed', async () => {
  await seed(1);
  assert.deepEqual((await call('GET')).json.fixedFields, []);
  await seed(-3);
  assert.deepEqual((await call('GET')).json.fixedFields.sort(), ['scoringMode', 'startDate', 'stepGoal', 'weighInDay']);
});
