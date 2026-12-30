// Each kind of Announcement, decided without a database, cron or Matrix.
// The Winner is in winner.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const a = require('../announcements');

const NY = 'America/New_York';
const est = (day, time = '10:00') => new Date(`${day}T${time}:00-05:00`);
const HOUR = 3600000;
const users = new Map([
  ['ann', { name: 'Ann Lee', picture: 'ann.png', steps: 9000 }],
  ['bob', { name: 'Bob Ray', steps: 12000 }],
]);
const participants = (over = {}) => ['ann', 'bob', 'gone'].map((userId) => ({ challengeId: 'c1', userId, ...over }));
const ctx = (now, over = {}) => ({ now, timeZone: NY, posted: new Set(), users, participants: participants(), ...over });
// Nothing may be due once its key is posted.
const once = (due, challenges, context) => {
  const first = due(challenges, context);
  assert.deepEqual(due(challenges, { ...context, posted: new Set(first.map((x) => x.key)) }), []);
  return first;
};

for (const [label, startDate, endDate] of [
  ['without a time', '2026-12-22', '2027-01-19'],
  ['with a time', '2026-12-22T08:00:00', '2027-01-19T08:00:00'],
]) {
  // Tuesday to Tuesday, and no Matrix room.
  const challenge = { _id: 'c1', name: 'Winter', startDate, endDate, weighInDay: 'monday', stepGoal: 8000, botName: 'Coach' };
  const tuesdays = { ...challenge, weighInDay: 'tuesday' };
  const v2 = { ...challenge, scoringMode: 'v2' };

  test(`dates ${label}: "first weigh-in" on the first Weigh-in Day only`, () => {
    const on = (day) => once(a.dueWeighInReminders, [challenge], ctx(est(day, '08:00')));
    assert.deepEqual(on('2026-12-22'), [], 'the start date is not a Weigh-in Day');
    const [first] = on('2026-12-28');
    assert.match(first.message, /first weigh-in day.*starting weight/);
    assert.deepEqual(first.cardData, { title: 'First Weigh-In Day!', subtitle: 'Log your starting weight', challengeName: 'Winter' });
    assert.deepEqual([first.key, first.sender, first.messageType, first.roomId], ['weigh-in:c1:2026-12-28', 'Coach', 'weighInReminderCard', null]);
    const [second] = on('2027-01-04');
    assert.equal(second.message, 'Today is weigh-in day! Please log your current weight to track your progress.');
  });

  test(`dates ${label}: weigh-in reminders on the first and last day, none outside`, () => {
    const titles = (day) => a.dueWeighInReminders([tuesdays], ctx(est(day, '08:00'))).map((x) => x.cardData.title);
    assert.deepEqual(titles('2026-12-15'), []);
    assert.deepEqual(titles('2026-12-22'), ['First Weigh-In Day!']);
    assert.deepEqual(titles('2027-01-19'), ['Weigh-In Day!']);
    assert.deepEqual(titles('2027-01-26'), []);
  });

  test(`dates ${label}: start reminder the day before, with the first Weigh-in Day`, () => {
    const on = (day) => once(a.dueStartReminders, [challenge], ctx(est(day, '08:00')));
    assert.deepEqual(on('2026-12-20'), []);
    assert.deepEqual(on('2026-12-22'), []);
    const [reminder] = on('2026-12-21');
    assert.equal(reminder.message, [
      'Reminder: The Winter challenge starts tomorrow (Tuesday, December 22, 2026)!',
      'The first weigh-in day is Monday, December 28, 2026.',
      'Get ready to crush your daily step goal of 8,000 steps!',
    ].join('\n\n'));
    assert.equal(reminder.cardData.title, 'Challenge starts tomorrow');
    assert.equal(reminder.cardData.subtitle, 'First weigh-in: Monday, December 28, 2026');
  });

  test(`dates ${label}: step update from the first day to the last, three times a day`, () => {
    const on = (day, hour, posted = new Set()) => a.dueStepUpdates([challenge], ctx(est(day, `${hour}:05`), { hour, posted }));
    for (const day of ['2026-12-22', '2027-01-19']) assert.equal(on(day, 12).length, 1, day);
    for (const day of ['2026-12-21', '2027-01-20']) assert.equal(on(day, 12).length, 0, day);
    const [noon] = on('2026-12-23', 12);
    assert.equal(noon.message, "Here is an update of everyone's step goal progress for today!\n\nBob - 12,000\nAnn - 9,000\n");
    assert.equal(noon.messageType, 'text');
    assert.equal(on('2026-12-23', 12, new Set([noon.key])).length, 0);
    assert.equal(on('2026-12-23', 21, new Set([noon.key])).length, 1);
  });

  test(`dates ${label}: Classic step goal card, only for a point earned today`, () => {
    const cards = (now, earned, over = {}, c = challenge) => once(a.dueStepGoalCards, [c],
      ctx(now, { participants: participants({ stepGoalPoints: 3, lastStepPointTimestamp: earned, ...over }).slice(0, 1) }));
    const [card] = cards(est('2026-12-23', '21:00'), est('2026-12-23', '00:00'));
    assert.equal(card.message, 'Ann just earned a step point! Great job reaching your daily step goal of 8,000 steps. Keep up the momentum!');
    assert.deepEqual([card.key, card.userId, card.userPicture], ['step-goal:c1:ann:2026-12-23', 'ann', 'ann.png']);
    assert.deepEqual(card.cardData, { userName: 'Ann', stepCount: 9000, stepGoal: 8000, achievement: 'Step Goal Achieved!' });
    assert.equal(cards(est('2027-01-19', '21:00'), est('2027-01-19')).length, 1, 'last day');
    assert.equal(cards(est('2026-12-23'), est('2026-12-22')).length, 0, 'earned yesterday');
    assert.equal(cards(est('2026-12-23'), undefined).length, 0);
    assert.equal(cards(est('2026-12-23'), est('2026-12-23'), { stepGoalPoints: 0 }).length, 0);
    assert.equal(cards(est('2026-12-23'), est('2026-12-23'), {}, v2).length, 0, 'Points v2 has its own cards');
    assert.equal(cards(est('2027-01-20'), est('2027-01-20')).length, 0, 'over');
  });

  test(`dates ${label}: goal bonus and weekly bonus cards for Points v2`, () => {
    const row = (over = {}) => ({
      userId: 'ann', name: 'Ann Lee', picture: 'ann.png', stepGoal: 8000, today: { date: '2027-01-06', steps: 10400, goalBonusPoints: 2 },
      weeks: [
        { index: 0, startDate: '2026-12-22', activeDays: 6, points: 5 },
        { index: 1, startDate: '2026-12-29', activeDays: 5, points: 5 }, // ended Jan 4
        { index: 2, startDate: '2027-01-05', activeDays: 5, points: 5 },
        { index: 3, startDate: '2027-01-12', activeDays: 0, points: 0 },
      ],
      ...over,
    });
    const cards = (now, rows, c = v2) => once(a.dueBonusCards, [c], ctx(now, { leaderboards: new Map([['c1', rows]]) }));
    const [goal, weekly, ...rest] = cards(est('2027-01-06'), [row()]);
    assert.deepEqual(rest, []);
    assert.equal(goal.message, 'Ann hit the 8,000-step goal today: +2 bonus points!');
    assert.deepEqual([goal.key, goal.cardData.points], ['goal-bonus:c1:ann:2027-01-06', 2]);
    assert.equal(weekly.message, 'Ann was active 5 days in week 3: +5 weekly bonus!');
    assert.equal(weekly.key, 'weekly-bonus:c1:ann:2');
    // The day after a week ends it can still be announced; today's points must be today's.
    assert.deepEqual(cards(est('2027-01-05'), [row()]).map((x) => x.key), ['weekly-bonus:c1:ann:1', 'weekly-bonus:c1:ann:2']);
    assert.deepEqual(cards(est('2027-01-06'), [row({ weeks: [], today: { date: '2027-01-06', steps: 1, goalBonusPoints: 0 } })]), []);
    assert.deepEqual(cards(est('2027-01-06'), [row()], challenge), [], 'not for Classic');
    const last = [row({ today: { date: '2027-01-20', steps: 9000, goalBonusPoints: 2 }, weeks: [{ index: 4, startDate: '2027-01-14', activeDays: 6, points: 5 }] })];
    assert.equal(cards(est('2027-01-19', '23:50'), last).length, 1, 'until the last day ends');
    assert.equal(cards(est('2027-01-20', '00:10'), last).length, 0, 'not in the 48 hours after it');
    assert.deepEqual(a.dueBonusCards([v2], ctx(est('2027-01-06'), { leaderboards: new Map() })), [], 'scores could not be loaded');
  });

  test(`dates ${label}: weight-loss card for yesterday's Weigh-in below the Starting Weight`, () => {
    const cards = (day, weights, c = challenge, startingWeight = 200) => once(a.dueWeightLossCards, [c],
      ctx(est(day, '09:00'), { participants: participants({ startingWeight }), yesterdaysWeights: new Map(Object.entries(weights)) }));
    const due = cards('2027-01-05', { ann: 196.5, bob: 200 });
    assert.equal(due.length, 1, 'Bob is not below his Starting Weight');
    // The push notification and Matrix use this text too.
    assert.equal(due[0].message, "Congratulations Ann! You've lost 1.8% of your starting weight since the start of the challenge. That's amazing progress - keep up the great work!");
    assert.deepEqual(due[0].cardData, { userName: 'Ann', weightLossPercentage: 1.8 }, 'a percentage and no weights');
    assert.match(cards('2027-01-05', { ann: 194 })[0].message, /lost 3\.0% of/);
    assert.equal(cards('2027-01-05', { ann: 199.8 })[0].cardData.weightLossPercentage, 0.1);
    assert.deepEqual(cards('2027-01-05', { ann: 199.95 }), [], 'rounds to 0.0%');
    assert.deepEqual(cards('2027-01-05', {}), [], 'no Weigh-in yesterday, whatever they lost before');
    assert.deepEqual(cards('2027-01-06', { ann: 196 }), [], 'a Weight Reading on another day is no Weigh-in');
    assert.deepEqual(cards('2027-01-05', { ann: 196 }, challenge, null), [], 'no Starting Weight');
    assert.deepEqual(cards('2027-01-20', { ann: 190 }, tuesdays), [], 'none after the last day');
    assert.deepEqual(cards('2026-12-22', { ann: 190 }, challenge), [], 'the Monday before the start does not count');
  });

  test(`dates ${label}: someone gaining weight gets a card for a gain, in Points v2 only`, () => {
    const cards = (weight, scoringMode = 'v2') => once(a.dueWeightLossCards, [{ ...challenge, scoringMode }],
      ctx(est('2027-01-05', '09:00'), { participants: participants({ startingWeight: 150, weightGoal: 'gain' }), yesterdaysWeights: new Map([['ann', weight]]) }));
    const [card] = cards(151.8);
    assert.match(card.message, /^Congratulations Ann! You've gained 1\.2% of your starting weight/);
    assert.deepEqual(card.cardData, { userName: 'Ann', weightLossPercentage: 1.2, weightGoal: 'gain' });
    assert.deepEqual(cards(148), [], 'losing is not progress toward gaining');
    assert.deepEqual(cards(151.8, 'classic'), [], 'Classic only knows weight loss');
  });

  test(`dates ${label}: welcome for people who joined in the last day, not for long-time Participants`, () => {
    const now = est('2026-12-23');
    const cards = (hoursAgo, at = now) => once(a.dueWelcomes, [challenge], ctx(at, { participants: participants({ joinedAt: new Date(at - hoursAgo * HOUR) }).slice(0, 1) }));
    const [card] = cards(1);
    assert.equal(card.message, "Welcome Ann to the Winter challenge! We're excited to have you on this fitness journey. Let's achieve our goals together!");
    assert.equal(card.key, 'welcome:c1:ann');
    assert.equal(cards(23).length, 1);
    assert.equal(cards(25).length, 0, 'even though the Challenge has just started');
    assert.equal(cards(1, est('2026-12-10')).length, 1, 'before it starts');
    assert.equal(cards(1, est('2027-01-20')).length, 0, 'over');
  });
}

test('no Weigh-in Day: no weigh-in reminder, and the start reminder leaves it out', () => {
  const challenge = { _id: 'c1', name: 'Steps only', startDate: '2026-12-22', endDate: '2027-01-19' };
  assert.deepEqual(a.dueWeighInReminders([challenge], ctx(est('2026-12-28'))), []);
  const [reminder] = a.dueStartReminders([challenge], ctx(est('2026-12-21')));
  assert.doesNotMatch(reminder.message, /weigh/i);
  assert.equal(reminder.cardData.subtitle, 'Steps only');
});

test('cards from before keys existed are not repeated after the update', () => {
  const timestamp = est('2027-01-05', '21:00');
  const old = [
    ['winnerCard'], ['welcomeCard'], ['stepGoalCard'], ['goalBonusCard'], ['weeklyBonusCard', { weekIndex: 2 }], ['weightLossCard'], ['weighInReminderCard'], ['startReminderCard'], ['text'],
  ].map(([messageType, cardData]) => ({ challengeId: 'c1', userId: 'ann', messageType, cardData, timestamp }));
  assert.deepEqual([...a.postedKeys(old, NY)], [
    'winner:c1', 'welcome:c1:ann', 'step-goal:c1:ann:2027-01-05', 'goal-bonus:c1:ann:2027-01-05', 'weekly-bonus:c1:ann:2',
    'weight-loss:c1:ann:2027-01-04', 'weigh-in:c1:2027-01-05', 'start:c1:2027-01-06',
  ]);
  assert.deepEqual([...a.postedKeys([{ messageType: 'text', announcementKey: 'step-update:c1:2027-01-05:12', timestamp }], NY)], ['step-update:c1:2027-01-05:12']);
});
