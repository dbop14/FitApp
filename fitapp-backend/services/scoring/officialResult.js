// When a Challenge starts, ends and gets its Official Result. Pure: no database
// and no hidden clock (pass `now`).
//
// A Challenge runs for whole calendar days in APP_TIMEZONE. Its saved dates are
// strings that may carry a time ('2026-03-01T20:00:00'); only the day counts.
//
// The Official Result comes
//   Classic:   when the last day ends
//   Points v2: 48 hours after that, whatever data is missing (docs/adr/0003)
// The 48 hours are two calendar days, so the result becomes official at the same
// midnight the last day finalizes, also when the clocks change in between.

const { FINALIZE_AFTER_HOURS } = require('../../config/scoringV2');
const { dayNumber, fromDayNumber } = require('./scoreChallengeV2');

const appTimeZone = () => process.env.APP_TIMEZONE || 'America/New_York';

// The calendar day of an instant in APP_TIMEZONE, as 'YYYY-MM-DD'.
function toYmd(date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: appTimeZone(), year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(date));
}

const addDays = (ymd, n) => fromDayNumber(dayNumber(ymd) + n);

// The day of a saved start or end date, or null if there is no valid one.
function challengeDay(value) {
  const match = /^(\d{4}-\d{2}-\d{2})(?:$|[T ])/.exec(String(value ?? ''));
  if (!match) return null;
  const n = dayNumber(match[1]);
  return Number.isFinite(n) && fromDayNumber(n) === match[1] ? match[1] : null;
}

// Milliseconds APP_TIMEZONE is ahead of UTC at an instant.
function zoneOffset(ms) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: appTimeZone(), hourCycle: 'h23',
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(ms)).map((p) => [p.type, Number(p.value)]));
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - ms;
}

// The instant a calendar day begins in APP_TIMEZONE. This is what
// FitnessHistory.normalizeDate stores when the process runs in that timezone
// (index.js sets it), but it doesn't depend on the process, so a script that
// forgets TZ reads and writes the same days.
function startOfDay(ymd) {
  const utcMidnight = Date.parse(`${ymd}T00:00:00Z`);
  const guess = utcMidnight - zoneOffset(utcMidnight);
  return new Date(utcMidnight - zoneOffset(guess)); // again, in case the clocks changed in between
}

// The first day has begun.
function hasStarted(challenge, now = new Date()) {
  const start = challengeDay(challenge.startDate);
  return Boolean(start) && toYmd(now) >= start;
}

// The last day is over (a Completed Challenge). False without a valid end date.
function isOver(challenge, now = new Date()) {
  const end = challengeDay(challenge.endDate);
  return Boolean(end) && toYmd(now) > end;
}

// The instant the result becomes official, or null without a valid end date.
function officialAt(challenge) {
  const end = challengeDay(challenge.endDate);
  if (!end) return null;
  const waitDays = challenge.scoringMode === 'v2' ? Math.ceil(FINALIZE_AFTER_HOURS / 24) : 0;
  return startOfDay(addDays(end, 1 + waitDays));
}

// The official moment has come, so no score may change any more.
function isPastOfficialAt(challenge, now = new Date()) {
  const at = officialAt(challenge);
  return Boolean(at) && now >= at;
}

// Nothing but the freeze itself (freezeResult.js) may change these scores.
function scoresAreClosed(challenge, now = new Date()) {
  return Boolean(challenge.officialResultAt) || isPastOfficialAt(challenge, now);
}

module.exports = { toYmd, startOfDay, challengeDay, addDays, hasStarted, isOver, officialAt, isPastOfficialAt, scoresAreClosed };
