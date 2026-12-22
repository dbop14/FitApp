// Runs the date tests again with the process in UTC, as in the bot's container.
process.env.TZ = 'UTC';
const { test } = require('node:test');
const assert = require('node:assert/strict');

test('this process is in UTC', () => {
  assert.equal(new Date('2026-07-15T12:00:00Z').getHours(), 12);
  assert.equal(new Date('2026-12-15T12:00:00Z').getHours(), 12);
});

require('./challengeDays.test');
require('./announcements.test');
require('./winner.test');
