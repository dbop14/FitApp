// The bot's Announcements are saved and pushed once per key.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { sign, startApp } = require('./helpers');
const { connectTestDb, resetTestDb, disconnectTestDb } = require('./db');
const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const ChatMessage = require('../models/ChatMessage');
const User = require('../models/User');

let app;
let path;
let id;
before(async () => { await connectTestDb(); app = await startApp(); });
after(async () => { await app.close(); await disconnectTestDb(); });
beforeEach(async () => {
  await resetTestDb();
  const c = await Challenge.create({ name: 'C', startDate: '2026-12-01', endDate: '2026-12-21', matrixRoomId: undefined });
  id = c._id.toString();
  path = `/api/chat/${id}/messages`;
  await User.create({ googleId: 'ann', name: 'Ann', email: 'ann@example.com' });
  await ChallengeParticipant.create({ challengeId: id, userId: 'ann' });
});

const post = (body, headers = { 'x-bot-secret': process.env.BOT_PASSWORD }) => fetch(app.base + path, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
});
const card = (over = {}) => ({ sender: 'Coach', message: 'Ann won', isBot: true, messageType: 'winnerCard', announcementKey: `winner:${id}`, ...over });

// Pushes go to each Participant after the save, so finding them marks one round of pushes.
async function pushRounds(run) {
  const find = ChallengeParticipant.find;
  let rounds = 0;
  ChallengeParticipant.find = function (...args) { rounds += 1; return find.apply(this, args); };
  try { await run(); } finally { ChallengeParticipant.find = find; }
  return rounds;
}

test('the same key twice is saved and pushed once', async () => {
  const rounds = await pushRounds(async () => {
    assert.equal((await post(card())).status, 201);
    const again = await post(card({ message: 'Ann won again' }));
    assert.deepEqual([again.status, await again.json()], [200, { duplicate: true }]);
  });
  assert.equal(rounds, 1);
  assert.deepEqual((await ChatMessage.find({})).map((m) => m.message), ['Ann won']);
});

test('overlapping posts of the same key are saved once', async () => {
  const statuses = (await Promise.all(Array.from({ length: 5 }, () => post(card())))).map((r) => r.status);
  assert.deepEqual(statuses.sort(), [200, 200, 200, 200, 201]);
  assert.equal(await ChatMessage.countDocuments({}), 1);
});

test('one failure to make the index does not block later Announcements', async () => {
  const { createIndexes } = ChatMessage;
  ChatMessage.createIndexes = async () => { throw new Error('MongoDB hiccup'); };
  try { assert.equal((await post(card())).status, 500); } finally { ChatMessage.createIndexes = createIndexes; }
  assert.equal(await ChatMessage.countDocuments({}), 0);
  assert.equal((await post(card())).status, 201);
});

test('messages without a key are not limited', async () => {
  for (let i = 0; i < 2; i += 1) assert.equal((await post(card({ announcementKey: undefined }))).status, 201);
  assert.equal(await ChatMessage.countDocuments({}), 2);
});

test('a failing push still counts as posted, so the bot does not repeat it', async () => {
  const find = ChallengeParticipant.find;
  ChallengeParticipant.find = () => { throw new Error('push failed'); };
  try { assert.equal((await post(card())).status, 201); } finally { ChallengeParticipant.find = find; }
  assert.equal(await ChatMessage.countDocuments({}), 1);
});

test('a person cannot claim a key and block an Announcement', async () => {
  assert.equal((await post(card(), { Authorization: `Bearer ${sign('ann')}` })).status, 201);
  assert.equal((await post(card())).status, 201);
  assert.equal(await ChatMessage.countDocuments({ announcementKey: `winner:${id}` }), 1);
});
