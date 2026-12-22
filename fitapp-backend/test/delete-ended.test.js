// scripts/deleteEndedChallenges.js
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
require('./helpers');
const { connectTestDb, resetTestDb, disconnectTestDb, daysFromToday, ymd } = require('./db');
const mongoose = require('mongoose');
const deleteEndedChallenges = require('../scripts/deleteEndedChallenges');
const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const ChatMessage = require('../models/ChatMessage');
const FitnessHistory = require('../models/FitnessHistory');
const SourceLock = require('../models/SourceLock');
const User = require('../models/User');

const day = (n) => ymd(daysFromToday(n));
const ENDED = ['classic ended yesterday', 'v2 past 48 hours'];
const INVALID = ['no dates', 'bad end', 'bad start'];
const KEPT = ['v2 inside 48 hours', 'last day today', 'running v2', 'upcoming', ...INVALID];

before(connectTestDb);
after(disconnectTestDb);
beforeEach(async () => {
  await resetTestDb();
  await User.create({ googleId: 'ann', name: 'ann' });
  await FitnessHistory.create({ userId: 'ann', date: daysFromToday(-5), steps: 9000 });
  const dates = {
    'classic ended yesterday': ['classic', `${day(-10)}T08:00:00`, `${day(-1)}T20:00:00`],
    'v2 past 48 hours': ['v2', day(-10), day(-3)],
    'v2 inside 48 hours': ['v2', day(-10), day(-2)],
    'last day today': ['classic', day(-10), `${day(0)}T00:00:00`],
    'running v2': ['v2', day(-1), day(9)],
    upcoming: ['classic', day(1), day(9)],
    'no dates': ['classic'],
    'bad end': ['classic', day(-10), 'soon'],
    'bad start': ['classic', 'then', day(-5)],
  };
  for (const [name, [scoringMode, startDate, endDate]] of Object.entries(dates)) {
    const c = await Challenge.create({ name, scoringMode, startDate, endDate, challengeCode: `CODE-${name}`, matrixRoomId: '!room' });
    await ChallengeParticipant.create({ challengeId: c._id.toString(), userId: 'ann', points: 5 });
    await SourceLock.create({ challengeId: c._id.toString(), userId: 'left', lockedSource: 'whoop' });
    await ChatMessage.create([1, 2].map((n) => ({ challengeId: c._id.toString(), sender: 'ann', message: `m${n}` })));
  }
});

const dump = async () => {
  const out = {};
  for (const { collectionName } of await mongoose.connection.db.collections()) {
    out[collectionName] = await mongoose.connection.db.collection(collectionName).find({}).sort({ _id: 1 }).toArray();
  }
  return out;
};
const names = (list) => list.map((c) => c.name).sort();

test('by default it lists the ended Challenges and changes nothing', async () => {
  const before = await dump();
  const lines = [];
  const { ended, invalid } = await deleteEndedChallenges({ log: (l) => lines.push(l) });
  assert.deepEqual(names(ended), [...ENDED].sort());
  assert.deepEqual(names(invalid), [...INVALID].sort());
  assert.deepEqual(await dump(), before);
  const text = lines.join('\n');
  assert.ok(text.includes(`- v2 past 48 hours [CODE-v2 past 48 hours] ${day(-10)} to ${day(-3)}, Points v2, 1 participants, 2 messages`), text);
  assert.match(text, /Dry run/);
  assert.ok(!text.includes('upcoming'));
});

test('with doDelete it deletes only them, with their Participants and chat', async () => {
  const before = await dump();
  await deleteEndedChallenges({ doDelete: true, log: () => {} });
  const after = await dump();
  assert.deepEqual(names(after.challenges), [...KEPT].sort());
  const gone = new Set(before.challenges.filter((c) => ENDED.includes(c.name)).map((c) => c._id.toString()));
  for (const collection of ['challengeparticipants', 'chatmessages', 'sourcelocks']) {
    assert.deepEqual(after[collection], before[collection].filter((r) => !gone.has(r.challengeId)), collection);
  }
  assert.deepEqual(after.challenges, before.challenges.filter((c) => !gone.has(c._id.toString())));
  assert.deepEqual(after.users, before.users);
  assert.deepEqual(after.fitnesshistories, before.fitnesshistories);
});
