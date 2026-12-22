const { test } = require('node:test');
const assert = require('node:assert/strict');
const { weighInReminder, startReminder } = require('../reminders');

for (const [label, startDate, endDate] of [
  ['without a time', '2026-12-22', '2027-01-19'],
  ['with a time', '2026-12-22T08:00:00', '2027-01-19T08:00:00'],
]) {
  const challenge = { name: 'Winter', startDate, endDate, weighInDay: 'monday', stepGoal: 8000 }; // Tuesday to Tuesday

  test(`dates saved ${label}: first wording on the first Weigh-in Day only`, () => {
    assert.equal(weighInReminder(challenge, '2026-12-22'), null, 'the start date is not a Weigh-in Day');
    const first = weighInReminder(challenge, '2026-12-28');
    assert.match(first.message, /first weigh-in day.*starting weight/);
    assert.deepEqual(first.cardData, { title: 'First Weigh-In Day!', subtitle: 'Log your starting weight', challengeName: 'Winter' });
    const second = weighInReminder(challenge, '2027-01-04');
    assert.equal(second.message, 'Today is weigh-in day! Please log your current weight to track your progress.');
    assert.equal(second.cardData.title, 'Weigh-In Day!');
  });

  test(`dates saved ${label}: reminders on the first and last day, none outside`, () => {
    const tuesdays = { ...challenge, weighInDay: 'tuesday' };
    assert.equal(weighInReminder(tuesdays, '2026-12-15'), null);
    assert.equal(weighInReminder(tuesdays, '2026-12-22').cardData.title, 'First Weigh-In Day!');
    assert.equal(weighInReminder(tuesdays, '2027-01-19').cardData.title, 'Weigh-In Day!');
    assert.equal(weighInReminder(tuesdays, '2027-01-26'), null);
  });

  test(`dates saved ${label}: start reminder the day before, with the first Weigh-in Day`, () => {
    assert.equal(startReminder(challenge, '2026-12-20'), null);
    assert.equal(startReminder(challenge, '2026-12-22'), null);
    assert.equal(startReminder(challenge, '2026-12-21').message, [
      'Reminder: The Winter challenge starts tomorrow (Tuesday, December 22, 2026)!',
      'The first weigh-in day is Monday, December 28, 2026.',
      'Get ready to crush your daily step goal of 8,000 steps!',
    ].join('\n\n'));
  });
}

test('no Weigh-in Day: no weigh-in reminder, and the start reminder leaves it out', () => {
  const challenge = { name: 'Steps only', startDate: '2026-12-22', endDate: '2027-01-19' };
  assert.equal(weighInReminder(challenge, '2026-12-28'), null);
  assert.doesNotMatch(startReminder(challenge, '2026-12-21').message, /weigh/i);
});
