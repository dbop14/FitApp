const { test } = require('node:test');
const assert = require('node:assert/strict');
const { addDays, weekdayOf, formatDay, dayOf, dayBounds, savedDay, isActiveOn, hasEndedBy, firstWeighInDay } = require('../challengeDays');

const NY = 'America/New_York';
const HOUR = 3600000;
const postedOn = (instant, day) => {
  const { start, end } = dayBounds(day, NY);
  const t = new Date(instant);
  return t >= start && t < end;
};

test('a card posted at 9pm Eastern counts as posted that day, winter and summer', () => {
  assert.equal(dayOf(new Date('2026-12-22T21:00:00-05:00'), NY), '2026-12-22');
  assert.equal(postedOn('2026-12-22T21:00:00-05:00', '2026-12-22'), true);
  assert.equal(postedOn('2026-12-22T21:00:00-05:00', '2026-12-23'), false);
  assert.equal(postedOn('2026-07-15T21:00:00-04:00', '2026-07-15'), true);
  assert.equal(postedOn('2026-07-15T21:00:00-04:00', '2026-07-16'), false);
});

test('a day runs from midnight to midnight Eastern', () => {
  const { start, end } = dayBounds('2026-12-22', NY);
  assert.equal(start.toISOString(), '2026-12-22T05:00:00.000Z');
  assert.equal(end.toISOString(), '2026-12-23T05:00:00.000Z');
  assert.equal(postedOn('2026-12-21T23:59:59-05:00', '2026-12-22'), false);
  assert.equal(postedOn('2026-12-22T00:00:00-05:00', '2026-12-22'), true);
});

test('the days the clocks change are 23 and 25 hours long', () => {
  const spring = dayBounds('2026-03-08', NY);
  assert.equal(spring.start.toISOString(), '2026-03-08T05:00:00.000Z');
  assert.equal(spring.end - spring.start, 23 * HOUR);
  const autumn = dayBounds('2026-11-01', NY);
  assert.equal(autumn.start.toISOString(), '2026-11-01T04:00:00.000Z');
  assert.equal(autumn.end - autumn.start, 25 * HOUR);
  assert.equal(postedOn('2026-03-08T21:00:00-04:00', '2026-03-08'), true);
  assert.equal(postedOn('2026-11-01T21:00:00-05:00', '2026-11-01'), true);
  assert.equal(postedOn('2026-11-01T23:59:59-05:00', '2026-11-01'), true);
  assert.equal(postedOn('2026-11-01T23:59:59-05:00', '2026-11-02'), false);
});

test('every hour of a year falls inside the bounds of its own day', () => {
  for (let t = Date.parse('2026-01-01T05:30:00Z'); t < Date.parse('2027-01-01T05:00:00Z'); t += HOUR) {
    assert.ok(postedOn(t, dayOf(new Date(t), NY)), new Date(t).toISOString());
  }
});

test('addDays, weekdayOf and formatDay work on calendar days', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-08', 1), '2026-03-09');
  assert.equal(addDays('2026-11-02', -1), '2026-11-01');
  assert.equal(weekdayOf('2026-12-22'), 'tuesday');
  assert.equal(formatDay('2026-12-28'), 'Monday, December 28, 2026');
});

test('a saved time is ignored', () => {
  assert.equal(savedDay('2026-12-22'), '2026-12-22');
  assert.equal(savedDay('2026-12-22T08:00:00'), '2026-12-22');
  assert.equal(savedDay('2026-12-22T23:59:00'), '2026-12-22');
  for (const bad of [undefined, null, '', 'soon', '2026-13-45']) assert.equal(savedDay(bad), null);
});

for (const [label, startDate, endDate] of [
  ['without a time', '2026-12-22', '2027-01-20'],
  ['with a time', '2026-12-22T08:00:00', '2027-01-20T08:00:00'],
]) {
  test(`dates saved ${label}: active from the first day to the last`, () => {
    const c = { startDate, endDate };
    assert.equal(isActiveOn(c, '2026-12-21'), false);
    assert.equal(isActiveOn(c, '2026-12-22'), true);
    assert.equal(isActiveOn(c, '2027-01-20'), true);
    assert.equal(isActiveOn(c, '2027-01-21'), false);
    assert.equal(hasEndedBy(c, '2027-01-20'), false, 'not over on its last day');
    assert.equal(hasEndedBy(c, '2027-01-21'), true);
  });

  test(`dates saved ${label}: first Weigh-in Day is on or after the start`, () => {
    const c = { startDate, endDate }; // starts on a Tuesday
    assert.equal(firstWeighInDay({ ...c, weighInDay: 'tuesday' }), '2026-12-22');
    assert.equal(firstWeighInDay({ ...c, weighInDay: 'Wednesday' }), '2026-12-23');
    assert.equal(firstWeighInDay({ ...c, weighInDay: 'monday' }), '2026-12-28');
  });
}

test('no first Weigh-in Day when none is set or the Challenge ends before it', () => {
  assert.equal(firstWeighInDay({ startDate: '2026-12-22', endDate: '2027-01-20' }), null);
  assert.equal(firstWeighInDay({ startDate: '2026-12-22', endDate: '2026-12-25', weighInDay: 'monday' }), null);
});

test('a Challenge without usable dates is never active or over', () => {
  assert.equal(isActiveOn({ startDate: '2026-12-22' }, '2026-12-23'), false);
  assert.equal(hasEndedBy({}, '2026-12-23'), false);
});
