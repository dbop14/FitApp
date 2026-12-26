// Points v2 Starting Weight: the weight of the Participant's first Weigh-in, a
// weight recorded on the Weigh-in Day while the Challenge runs. The recount and the
// final count (freezeResult.js) call this, so hand-entered and synced weights follow
// the same rule. Classic never comes here.
//
// startingWeightDate records which Weigh-in it came from. A Starting Weight without
// that date was stored before this rule and may come from another day. It is left
// alone, so nobody's running score changes, unless the Participant enters their
// first Weigh-in by hand.

const FitnessHistory = require('../../models/FitnessHistory');
const { challengeDay, scoresAreClosed, toYmd } = require('./officialResult');
const { isOnWeighInDay, ymdToLocalDate } = require('./recountV2');

const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);

const isBeforeStart = (challenge, ymd) => ymd < (challengeDay(challenge.startDate) || ymd);
const isAfterEnd = (challenge, ymd) => ymd > (challengeDay(challenge.endDate) || ymd);
const isWeighIn = (challenge, ymd) => !isBeforeStart(challenge, ymd) && !isAfterEnd(challenge, ymd) && isOnWeighInDay(challenge, ymd);

// Why a weight recorded now for `ymd` doesn't count in this challenge, or null if it does.
function whyNotCounted(challenge, ymd, now = new Date()) {
  const saved = `Weight saved, but it won't count in "${challenge.name}"`;
  if (isBeforeStart(challenge, ymd)) return `${saved}: the challenge hasn't started yet.`;
  if (isAfterEnd(challenge, ymd)) return `${saved}: the challenge is over.`;
  if (scoresAreClosed(challenge, now)) return `${saved}: its scores are final.`;
  if (!isOnWeighInDay(challenge, ymd)) {
    return `${saved}. Only weights recorded on the weigh-in day, ${capitalize(String(challenge.weighInDay))}, count.`;
  }
  return null;
}

async function findFirstWeighIn(challenge, userId, asOf) {
  const start = challengeDay(challenge.startDate);
  if (!start) return null;
  const today = toYmd(asOf);
  const rows = await FitnessHistory.find({
    userId, weight: { $gt: 0 }, date: { $gte: ymdToLocalDate(start) },
  }).sort({ date: 1 }).select('date weight').lean();
  for (const row of rows) {
    const date = toYmd(row.date);
    if (date <= today && isWeighIn(challenge, date)) return { date, weight: row.weight };
  }
  return null;
}

// Sets participant.startingWeight from the first Weigh-in; the caller saves.
// Once a result is due, only the final count's save keeps it (see ChallengeParticipant).
// `enteredYmd` is the day of a weight the Participant just entered by hand.
async function applyStartingWeight(challenge, participant, { asOf = new Date(), enteredYmd = null } = {}) {
  const first = await findFirstWeighIn(challenge, participant.userId, asOf);
  if (!first) return;
  const { startingWeight, startingWeightDate: from } = participant;
  if (startingWeight && !from && startingWeight !== first.weight && enteredYmd !== first.date) return;
  // The Weigh-in it came from lost its weight to a sync: don't slide to a later one.
  if (startingWeight && from && first.date > from && !isBeforeStart(challenge, from)) return;
  participant.startingWeight = first.weight;
  participant.startingWeightDate = first.date;
}

module.exports = { applyStartingWeight, findFirstWeighIn, whyNotCounted };
