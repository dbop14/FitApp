const { test } = require('node:test');
const assert = require('node:assert/strict');
const { awaitingWinner, dueWinners } = require('../announcements');
const { createDelivery } = require('../delivery');

const NY = 'America/New_York';
const at = (s) => new Date(s);
// Classic: last day Dec 21, official at midnight. Points v2: 48 hours later.
const challenge = (over = {}) => ({
  _id: 'c1', name: 'Winter', startDate: '2026-12-01T08:00:00', endDate: '2026-12-21T20:00:00', matrixRoomId: '!r:x', botName: 'Coach', ...over,
});
const person = (userId, name, rank, points, breakdown) => ({ userId, name, picture: `${userId}.png`, rank, points, breakdown });
const classic = (over = {}) => ({
  scoringMode: 'classic', official: true, officialAt: '2026-12-22T05:00:00.000Z', winners: ['ann'],
  standings: [person('ann', 'Ann Lee', 1, 12, { steps: 10, weightLoss: 2 }), person('bob', 'Bob Ray', 2, 9, { steps: 9, weightLoss: 0 })], ...over,
});
const v2Breakdown = { steps: 180.2, goalBonus: 30, effort: 21.2, strength: 8, weekly: 10, weightLoss: 2 };
const v2 = (over = {}) => ({
  scoringMode: 'v2', official: true, officialAt: '2026-12-24T05:00:00.000Z', winners: ['ann'],
  standings: [person('ann', 'Ann Lee', 1, 251.4, v2Breakdown), person('bob', 'Bob Ray', 2, 9, { ...v2Breakdown, steps: 1 })], ...over,
});
const due = (result, over = {}, c = challenge()) => dueWinners([c], {
  standings: new Map(result ? [['c1', result]] : []), posted: new Set(), since: at('2026-12-10T12:00:00-05:00'),
  now: at('2026-12-24T10:00:00-05:00'), timeZone: NY, ...over,
});

test('a single Classic Winner, with the breakdown', () => {
  const [a, ...rest] = due(classic());
  assert.equal(rest.length, 0);
  assert.equal(a.message, [
    'Challenge Complete! The winner of Winter is Ann with 12 total points!', '',
    'Breakdown:', '- Step Goal Points: 10', '- Weight Loss Points: 2', '',
    'Congratulations on your dedication and hard work!',
  ].join('\n'));
  assert.deepEqual([a.key, a.challengeId, a.sender, a.messageType, a.userId, a.userPicture], ['winner:c1', 'c1', 'Coach', 'winnerCard', 'ann', 'ann.png']);
  assert.deepEqual([a.cardData.userName, a.cardData.totalPoints], ['Ann', 12]);
});

test('a single Points v2 Winner, with all six categories', () => {
  const [a] = due(v2());
  assert.match(a.message, /winner of Winter is Ann with 251\.4 total points/);
  for (const line of ['Steps: 180.2', 'Daily goal bonus: 30', 'Effort Points: 21.2', 'Strength: 8', 'Weekly bonus: 10', 'Weight loss: 2']) assert.ok(a.message.includes(`- ${line}`), line);
});

for (const [mode, result] of [['Classic', classic], ['Points v2', v2]]) {
  test(`${mode}: a tie gets one card naming everyone, with the shared total and no breakdown`, () => {
    const cards = due(result({
      winners: ['ann', 'bob', 'cy'],
      standings: [person('ann', 'Ann Lee', 1, 7, {}), person('bob', 'Bob Ray', 1, 7, {}), person('cy', 'Cy Poe', 1, 7, {}), person('di', 'Di Fox', 4, 1, {})],
    }));
    assert.equal(cards.length, 1);
    assert.match(cards[0].message, /Winter is a tie: Ann, Bob and Cy win with 7 total points each!/);
    assert.doesNotMatch(cards[0].message, /Breakdown|Di/);
    assert.equal(cards[0].cardData.userName, 'Ann, Bob and Cy');
    assert.equal(cards[0].userId, undefined);
  });
}

test('tied Winners with the same first name are named in full', () => {
  const [a] = due(classic({ winners: ['a', 'b'], standings: [person('a', 'Ann Lee', 1, 7), person('b', 'Ann Ray', 1, 7)] }));
  assert.match(a.message, /Ann Lee and Ann Ray win/);
});

test('nothing until the backend says the result is official, whatever officialAt says', () => {
  assert.deepEqual(due(v2({ official: false, winners: [] })), []);
  assert.deepEqual(due(null), [], 'standings could not be loaded');
});

test('no Winner when the top score is 0', () => {
  assert.deepEqual(due(classic({ winners: [], standings: [person('ann', 'Ann Lee', 1, 0, {})] })), []);
});

test('tried for 7 days after the result is official, then never', () => {
  assert.equal(due(classic(), { now: at('2026-12-28T10:00:00-05:00') }).length, 1);
  assert.equal(due(classic(), { now: at('2026-12-29T10:00:00-05:00') }).length, 0);
});

test('only Challenges that are over, not announced, and ended after this went live', () => {
  const ask = (c, over = {}) => awaitingWinner([c], { posted: new Set(), since: at('2026-12-21T23:00:00-05:00'), now: at('2026-12-22T10:00:00-05:00'), timeZone: NY, ...over }).length;
  assert.equal(ask(challenge()), 1, 'last day was still running at go-live');
  assert.equal(ask(challenge(), { now: at('2026-12-21T10:00:00-05:00') }), 0, 'on its last day');
  assert.equal(ask(challenge(), { posted: new Set(['winner:c1']) }), 0, 'already announced');
  assert.equal(ask(challenge(), { since: at('2026-12-22T00:30:00-05:00') }), 0, 'ended before go-live');
  assert.deepEqual(due(v2(), { since: at('2026-12-22T00:30:00-05:00') }), [], 'also when its 48 hours end after go-live');
});

test('a failed Winner is announced at the next run, then never again, also after a restart', async () => {
  const chat = new Map(); // what MongoDB remembers
  let up = false;
  const save = async (a) => { if (!up) throw new Error('down'); if (chat.has(a.key)) return false; chat.set(a.key, a); return true; };
  const run = async (now) => {
    const outcomes = [];
    for (const a of due(classic(), { now: at(now), posted: new Set(chat.keys()) })) {
      outcomes.push(await createDelivery({ postToApp: save, saveToChat: save, copyToMatrix: async () => {} })(a));
    }
    return outcomes;
  };
  assert.deepEqual(await run('2026-12-22T10:00:00-05:00'), ['failed']);
  up = true;
  assert.deepEqual(await run('2026-12-23T10:00:00-05:00'), ['posted']);
  assert.deepEqual(await run('2026-12-24T10:00:00-05:00'), []);
  assert.equal(chat.size, 1);
});
