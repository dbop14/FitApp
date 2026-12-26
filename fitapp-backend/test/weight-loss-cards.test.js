// scripts/removeWeightsFromCards.js
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
require('./helpers');
const { connectTestDb, resetTestDb, disconnectTestDb } = require('./db');
const removeWeightsFromCards = require('../scripts/removeWeightsFromCards');
const ChatMessage = require('../models/ChatMessage');

const SINCE = "since the start of the challenge. That's amazing progress - keep up the great work!";
const pounds = (name, lost) => `Congratulations ${name}! You've lost ${lost} pounds ${SINCE}`;
const card = (fields) => ({
  challengeId: 'c1', sender: 'Coach', isBot: true, messageType: 'weightLossCard', userId: 'ann', userPicture: 'ann.png',
  timestamp: new Date('2026-12-15T14:00:00Z'), ...fields,
});
const weights = (startingWeight, currentWeight) => ({ startingWeight, currentWeight, weightLost: (startingWeight - currentWeight).toFixed(1) });

const OLD = {
  keyed: card({ announcementKey: 'weight-loss:c1:ann:2026-12-14', message: pounds('Ann', '3.5'), cardData: { userName: 'Ann', ...weights(200, 196.5) } }),
  // January 2026: pounds and a percentage saved as text, no key yet.
  january: card({
    message: "Congratulations Bob! You've lost 5.0 pounds (2.5% of your starting weight). That's amazing progress - keep up the great work!",
    cardData: { userName: 'Bob', ...weights(200, 195), weightLossPercentage: '2.5' },
  }),
  tiny: card({ message: pounds('Cy', '0.1'), cardData: { userName: 'Cy', ...weights(250, 249.9), weightLossPercentage: '0.0' } }),
  noStart: card({ message: pounds('Di', '4.0'), cardData: { userName: 'Di', weightLost: '4.0' } }),
  textOnly: card({ messageType: 'text', message: pounds('Ed', '104.0') }),
};
const NEW = [
  card({ announcementKey: 'weight-loss:c1:bob:2026-12-14', message: "Congratulations Bob! You've lost 1.8% of your starting weight", cardData: { userName: 'Bob', weightLossPercentage: 1.8 } }),
  card({ messageType: 'text', message: 'Bob has weighed in' }),
  card({ messageType: 'text', isBot: false, message: pounds('Me', '9.0') }), // a person's own words
];

const all = () => ChatMessage.find({}).sort({ _id: 1 }).lean();
let old;

before(connectTestDb);
after(disconnectTestDb);
beforeEach(async () => {
  await resetTestDb();
  await ChatMessage.create(NEW);
  old = {};
  for (const [name, fields] of Object.entries(OLD)) old[name] = (await ChatMessage.create(fields)).toObject();
});

test('by default it lists the old cards without their weights and changes nothing', async () => {
  const before = await all();
  const lines = [];
  assert.deepEqual(await removeWeightsFromCards({ log: (l) => lines.push(l) }), { found: 5, withoutPercentage: 3, changed: 0 });
  assert.deepEqual(await all(), before);
  const output = lines.join('\n');
  for (const { _id } of Object.values(old)) assert.ok(output.includes(String(_id)));
  assert.doesNotMatch(output, /196\.5|249\.9|3\.5|1\.8|2\.5|104\.0|You've lost/, 'no weight or percentage is printed');
  assert.match(output, /Dry run/);
});

test('--apply leaves a percentage, or no number, and keeps everything else', async () => {
  const untouched = await ChatMessage.find({ _id: { $nin: Object.values(old).map((m) => m._id) } }).lean();
  assert.equal((await removeWeightsFromCards({ apply: true, log: () => {} })).changed, 5);

  const expected = {
    keyed: [`Congratulations Ann! You've lost 1.8% of your starting weight ${SINCE}`, { userName: 'Ann', weightLossPercentage: 1.8 }],
    january: [`Congratulations Bob! You've lost 2.5% of your starting weight ${SINCE}`, { userName: 'Bob', weightLossPercentage: 2.5 }],
    tiny: [`Congratulations Cy! You've lost weight ${SINCE}`, { userName: 'Cy' }],
    noStart: [`Congratulations Di! You've lost weight ${SINCE}`, { userName: 'Di' }],
    textOnly: [`Congratulations Ed! You've lost weight ${SINCE}`, undefined],
  };
  for (const [name, [message, cardData]] of Object.entries(expected)) {
    const { message: m, cardData: c, ...rest } = await ChatMessage.findById(old[name]._id).lean();
    const { message: _m, cardData: _c, ...before } = old[name];
    assert.deepEqual([m, c], [message, cardData], name);
    assert.deepEqual(rest, before, name);
  }
  assert.deepEqual(await ChatMessage.find({ _id: { $in: untouched.map((m) => m._id) } }).lean(), untouched);

  const once = await all();
  assert.deepEqual(await removeWeightsFromCards({ apply: true, log: () => {} }), { found: 0, withoutPercentage: 0, changed: 0 });
  assert.deepEqual(await all(), once, 'running it twice is harmless');
});
