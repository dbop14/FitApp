// Decides the weigh-in and start reminders: whether one is due today and what it
// says. Sending it is index.js's job.
const { addDays, weekdayOf, formatDay, savedDay, isActiveOn, firstWeighInDay } = require('./challengeDays');

// Due on every Weigh-in Day of an Active Challenge. Null when not due.
function weighInReminder(challenge, today) {
  if (!isActiveOn(challenge, today)) return null;
  if (weekdayOf(today) !== String(challenge.weighInDay || '').toLowerCase()) return null;
  const first = today === firstWeighInDay(challenge);
  return {
    message: first
      ? 'Today is the first weigh-in day! Please log your current weight - this will be your starting weight for the challenge.'
      : 'Today is weigh-in day! Please log your current weight to track your progress.',
    cardData: {
      title: first ? 'First Weigh-In Day!' : 'Weigh-In Day!',
      subtitle: first ? 'Log your starting weight' : 'Log your current weight',
      challengeName: challenge.name,
    },
  };
}

// Due the day before a Challenge starts. Null when not due.
function startReminder(challenge, today) {
  const start = savedDay(challenge.startDate);
  if (!start || start !== addDays(today, 1)) return null;
  const weighIn = firstWeighInDay(challenge);
  return {
    message: [
      `Reminder: The ${challenge.name} challenge starts tomorrow (${formatDay(start)})!`,
      ...(weighIn ? [`The first weigh-in day is ${formatDay(weighIn)}.`] : []),
      `Get ready to crush your daily step goal of ${(challenge.stepGoal || 10000).toLocaleString('en-US')} steps!`,
    ].join('\n\n'),
  };
}

module.exports = { weighInReminder, startReminder };
