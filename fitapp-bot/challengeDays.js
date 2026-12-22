// Calendar days for the bot. A day is a 'YYYY-MM-DD' string, so comparing days
// is comparing strings. Only dayOf and dayBounds deal with real instants, and
// they take the app's timezone, so nothing here depends on the timezone the
// process runs in. No cron, MongoDB or Matrix in this file.

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

const utcNoon = (day) => new Date(`${day}T12:00:00Z`);

function addDays(day, n) {
  const d = utcNoon(day);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const weekdayOf = (day) => WEEKDAYS[utcNoon(day).getUTCDay()];

// 'Monday, December 28, 2026'
const formatDay = (day) => utcNoon(day).toLocaleDateString('en-US', {
  timeZone: 'UTC', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
});

// The calendar day an instant falls on in timeZone.
const dayOf = (instant, timeZone) => new Intl.DateTimeFormat('en-CA', {
  timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
}).format(instant);

// How far timeZone is ahead of UTC at instant t (ms), in ms.
function zoneOffsetMs(t, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23',
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(t)).map((p) => [p.type, p.value]));
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - t;
}

function midnight(day, timeZone) {
  const utcMidnight = Date.parse(`${day}T00:00:00Z`);
  const t = utcMidnight - zoneOffsetMs(utcMidnight, timeZone);
  return new Date(utcMidnight - zoneOffsetMs(t, timeZone)); // settle across a clock change
}

// The instants a day starts (inclusive) and ends (exclusive) in timeZone. The
// day the clocks change is 23 or 25 hours long.
const dayBounds = (day, timeZone) => ({ start: midnight(day, timeZone), end: midnight(addDays(day, 1), timeZone) });

// The day in a Challenge's saved start or end date, which may carry a time
// ('2026-12-22T08:00:00'). Challenges run for whole days, so the time is ignored.
// Null if there is no usable date.
function savedDay(value) {
  const day = String(value || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(utcNoon(day).getTime()) ? day : null;
}

// Active from the start of the first day to the end of the last.
function isActiveOn(challenge, day) {
  const start = savedDay(challenge.startDate);
  const end = savedDay(challenge.endDate);
  return Boolean(start && end && start <= day && day <= end);
}

// True once the last day is over.
function hasEndedBy(challenge, day) {
  const end = savedDay(challenge.endDate);
  return Boolean(end && end < day);
}

// The first Weigh-in Day on or after the start date. Null if there is no
// Weigh-in Day, or the Challenge ends before one comes round.
function firstWeighInDay(challenge) {
  const start = savedDay(challenge.startDate);
  const wanted = WEEKDAYS.indexOf(String(challenge.weighInDay || '').toLowerCase());
  if (!start || wanted === -1) return null;
  const day = addDays(start, (wanted - utcNoon(start).getUTCDay() + 7) % 7);
  const end = savedDay(challenge.endDate);
  return end && day > end ? null : day;
}

module.exports = { addDays, weekdayOf, formatDay, dayOf, dayBounds, savedDay, isActiveOn, hasEndedBy, firstWeighInDay };
