// The dates everything else relies on: started, over, official.
const { test } = require('node:test');
const assert = require('node:assert/strict');
delete process.env.APP_TIMEZONE; // America/New_York
const { challengeDay, hasStarted, isOver, officialAt, isPastOfficialAt } = require('../services/scoring/officialResult');

const at = (endDate, scoringMode) => officialAt({ endDate, scoringMode })?.toISOString();

test('Classic is official when its last day ends, Points v2 48 hours later', () => {
  assert.equal(at('2026-01-31', 'classic'), '2026-02-01T05:00:00.000Z');
  assert.equal(at('2026-01-31', undefined), '2026-02-01T05:00:00.000Z'); // old Challenges have no mode
  assert.equal(at('2026-01-31', 'v2'), '2026-02-03T05:00:00.000Z');
});

test('a time saved with the date is ignored', () => {
  for (const end of ['2026-01-31T08:00:00', '2026-01-31T23:59:59', '2026-01-31T02:00:00.000Z', '2026-01-31 20:00']) {
    assert.equal(at(end, 'classic'), at('2026-01-31', 'classic'), end);
  }
});

test('the official moment is local midnight on both sides of a clock change', () => {
  // Clocks go forward on 2026-03-08 and back on 2026-11-01.
  assert.equal(at('2026-03-07', 'classic'), '2026-03-08T05:00:00.000Z');
  assert.equal(at('2026-03-08', 'classic'), '2026-03-09T04:00:00.000Z');
  assert.equal(at('2026-03-07', 'v2'), '2026-03-10T04:00:00.000Z');
  assert.equal(at('2026-10-31', 'classic'), '2026-11-01T04:00:00.000Z');
  assert.equal(at('2026-10-31', 'v2'), '2026-11-03T05:00:00.000Z');
});

test('days follow APP_TIMEZONE', () => {
  process.env.APP_TIMEZONE = 'Australia/Sydney';
  try {
    assert.equal(at('2026-01-31', 'classic'), '2026-01-31T13:00:00.000Z');
    assert.equal(hasStarted({ startDate: '2026-01-31' }, new Date('2026-01-30T13:00:00Z')), true);
  } finally {
    delete process.env.APP_TIMEZONE;
  }
});

test('started and over change at local midnight', () => {
  const c = { startDate: '2026-01-10T20:00:00', endDate: '2026-01-31T08:00:00' };
  assert.equal(hasStarted(c, new Date('2026-01-10T04:59:59Z')), false);
  assert.equal(hasStarted(c, new Date('2026-01-10T05:00:00Z')), true);
  assert.equal(isOver(c, new Date('2026-02-01T04:59:59Z')), false);
  assert.equal(isOver(c, new Date('2026-02-01T05:00:00Z')), true);
  const v2 = { ...c, scoringMode: 'v2' };
  assert.equal(isPastOfficialAt(v2, new Date('2026-02-03T04:59:59Z')), false);
  assert.equal(isPastOfficialAt(v2, new Date('2026-02-03T05:00:00Z')), true);
});

test('without a valid date nothing has started, ended or become official', () => {
  for (const bad of [undefined, null, '', 'soon', '2026-02-30', '2026-13-01', '01/31/2026', '2026-01-311']) {
    assert.equal(challengeDay(bad), null, String(bad));
    assert.equal(officialAt({ endDate: bad }), null);
    assert.equal(hasStarted({ startDate: bad }), false);
    assert.equal(isOver({ endDate: bad }), false);
    assert.equal(isPastOfficialAt({ endDate: bad }), false);
  }
});
