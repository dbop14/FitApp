// What a Challenge Admin may change, and when. Pure.
// Once a Challenge has started its rules are fixed: only the name, photo and bot
// can change, and the end date can only move later. After the last day the end date
// is fixed too, so a Completed Challenge can't be reopened.
const { challengeDay, hasStarted, isOver, toYmd } = require('./scoring/officialResult');

const EDITABLE_FIELDS = ['name', 'startDate', 'endDate', 'stepGoal', 'weighInDay', 'scoringMode', 'botName', 'botAvatar'];
const FIXED_ONCE_STARTED = ['startDate', 'stepGoal', 'weighInDay', 'scoringMode'];
const LABELS = { startDate: 'start date', endDate: 'end date', stepGoal: 'step goal', weighInDay: 'weigh-in day', scoringMode: 'scoring mode' };
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

const VALID = {
  startDate: (v) => Boolean(challengeDay(v)),
  endDate: (v) => Boolean(challengeDay(v)),
  stepGoal: (v) => Number.isInteger(Number(v)) && Number(v) > 0,
  weighInDay: (v) => WEEKDAYS.includes(v),
  scoringMode: (v) => v === 'classic' || v === 'v2',
};

// Compare what a rule means, not how it is stored ('8000' is 8000, and a date's time is ignored).
const MEANING = {
  startDate: challengeDay,
  endDate: challengeDay,
  stepGoal: Number,
  weighInDay: (v) => String(v || '').toLowerCase(),
  scoringMode: (v) => v || 'classic',
};

// The fields that cannot change at all any more, for the edit screen.
function fixedFields(challenge, now = new Date()) {
  if (isOver(challenge, now)) return [...FIXED_ONCE_STARTED, 'endDate'];
  return hasStarted(challenge, now) ? [...FIXED_ONCE_STARTED] : [];
}

// Check an edit. Returns { changes } to apply, or { status, error } if any part is
// not allowed, in which case nothing should be saved.
function checkEdit(challenge, body, now = new Date()) {
  const over = isOver(challenge, now);
  const started = over || hasStarted(challenge, now);
  const fixed = fixedFields(challenge, now);
  const changes = {};
  for (const field of EDITABLE_FIELDS) {
    const value = body[field];
    if (value === undefined) continue;
    // Sending a rule back unchanged is fine.
    if (started && MEANING[field] && MEANING[field](value) === MEANING[field](challenge[field])) continue;
    if (fixed.includes(field)) {
      return { status: 409, error: `The ${LABELS[field]} can't change once the challenge ${over ? 'is over' : 'has started'}` };
    }
    if (VALID[field] && !VALID[field](value)) {
      return { status: 400, error: `That ${LABELS[field]} is not valid` };
    }
    changes[field] = value;
  }

  const newEnd = challengeDay(changes.endDate);
  if (started && newEnd && newEnd < (challengeDay(challenge.endDate) || toYmd(now))) {
    return { status: 409, error: 'Once the challenge has started, the end date can only move later' };
  }
  const start = challengeDay(changes.startDate ?? challenge.startDate);
  const end = challengeDay(changes.endDate ?? challenge.endDate);
  if ((changes.startDate || changes.endDate) && start && end && end < start) {
    return { status: 400, error: 'The end date cannot be before the start date' };
  }
  return { changes };
}

// A Weight Goal sent when creating or joining. Older versions of the app send none.
const isWeightGoal = (v) => v === undefined || v === null || v === 'lose' || v === 'gain';

module.exports = { checkEdit, fixedFields, isWeightGoal };
