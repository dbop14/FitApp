const { test } = require('node:test');
const assert = require('node:assert/strict');
const { roomOptions } = require('../matrixRoom');

test("a Challenge's Matrix room is invite-only and not listed", () => {
  const options = roomOptions({ _id: 'abc', name: 'Winter', stepGoal: 8000, startDate: '2026-12-22', endDate: '2027-01-22' });
  assert.deepEqual(options, {
    preset: 'private_chat',
    visibility: 'private',
    name: 'Winter - Fitness Challenge',
    topic: 'Fitness challenge: 8000 steps daily goal. Duration: 2026-12-22 to 2027-01-22',
    room_alias_name: 'challenge-abc',
  });
});

test('the room topic gives the days, not the times they were saved with', () => {
  const { topic } = roomOptions({ _id: '1', name: 'C', stepGoal: 8000, startDate: '2026-12-22T08:00:00', endDate: '2027-01-22T20:00:00' });
  assert.equal(topic, 'Fitness challenge: 8000 steps daily goal. Duration: 2026-12-22 to 2027-01-22');
});
