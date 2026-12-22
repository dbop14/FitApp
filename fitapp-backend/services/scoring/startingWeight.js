// Points v2 Starting Weight: the weight of the Participant's first Weigh-in, a
// weight recorded on the Weigh-in Day while the Challenge runs. The recount calls
// this, so hand-entered and synced weights follow the same rule. Classic never
// comes here.
//
// startingWeightDate records which Weigh-in it came from. A Starting Weight without
// that date was stored before this rule and may come from another day. It is left
// alone, so nobody's running score changes, unless the Participant enters their
// first Weigh-in by hand.

const FitnessHistory = require('../../models/FitnessHistory');
const { FINALIZE_AFTER_HOURS } = require('../../config/scoringV2');
const { dayNumber } = require('./scoreChallengeV2');
const { isOnWeighInDay, toYmd, ymdToLocalDate } = require('./recountV2');

const day = (value) => String(value).slice(0, 10);
const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// Why a weight recorded on `ymd` doesn't count in this challenge, or null if it does.
function whyNotCounted(challenge, ymd) {
  const saved = `Weight saved, but it won't count in "${challenge.name}"`;
  if (challenge.startDate && ymd < day(challenge.startDate)) return `${saved}: the challenge hasn't started yet.`;
  if (challenge.endDate && ymd > day(challenge.endDate)) return `${saved}: the challenge is over.`;
  if (!isOnWeighInDay(challenge, ymd)) {
    return `${saved}. Only weights recorded on the weigh-in day, ${capitalize(String(challenge.weighInDay))}, count.`;
  }
  return null;
}

// Is the result official: have FINALIZE_AFTER_HOURS passed since the last day ended?
// Counted in calendar days, so a clock change doesn't move it.
function isResultOfficial(challenge, now = new Date()) {
  if (!challenge.endDate) return false;
  return dayNumber(toYmd(now)) - dayNumber(day(challenge.endDate)) > FINALIZE_AFTER_HOURS / 24;
}

async function findFirstWeighIn(challenge, userId, asOf) {
  if (!challenge.startDate) return null;
  const today = toYmd(asOf);
  const rows = await FitnessHistory.find({
    userId, weight: { $gt: 0 }, date: { $gte: ymdToLocalDate(day(challenge.startDate)) },
  }).sort({ date: 1 }).select('date weight').lean();
  for (const row of rows) {
    const date = toYmd(row.date);
    if (date <= today && !whyNotCounted(challenge, date)) return { date, weight: row.weight };
  }
  return null;
}

// Sets participant.startingWeight from the first Weigh-in; the caller saves.
// `enteredYmd` is the day of a weight the Participant just entered by hand.
async function applyStartingWeight(challenge, participant, { asOf = new Date(), enteredYmd = null } = {}) {
  if (isResultOfficial(challenge, asOf)) return; // finished: scores no longer change
  const first = await findFirstWeighIn(challenge, participant.userId, asOf);
  if (!first) return;
  const { startingWeight, startingWeightDate: from } = participant;
  if (startingWeight && !from && startingWeight !== first.weight && enteredYmd !== first.date) return;
  // The Weigh-in it came from lost its weight to a sync: don't slide to a later one.
  if (startingWeight && from && first.date > from && from >= day(challenge.startDate)) return;
  participant.startingWeight = first.weight;
  participant.startingWeightDate = first.date;
}

module.exports = { applyStartingWeight, findFirstWeighIn, isResultOfficial, whyNotCounted };
