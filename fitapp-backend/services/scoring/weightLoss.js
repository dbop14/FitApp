// The Weight-loss Percentage: all that other Participants see of someone's weight
// (docs/adr/0004). Always give it the weights the Weight-loss Points came from.
const SCORING_V2 = require('../../config/scoringV2');
const { dayNumber } = require('./scoreChallengeV2');
const { challengeDay } = require('./officialResult');

const percentLost = (startingWeight, weight) => (
  startingWeight > 0 && weight > 0 ? Math.max(0, ((startingWeight - weight) / startingWeight) * 100) : null);

// One decimal, never below 0. Null when there is nothing to work it out from.
function weightLossPercentage(startingWeight, weight) {
  const lost = percentLost(startingWeight, weight);
  return lost === null ? null : Math.round(lost * 10) / 10;
}

// The Weight-loss Points a percentage earns in a Challenge that is over.
function finalPoints(challenge, lost) {
  if (challenge.scoringMode !== 'v2') return Math.round(lost);
  const days = dayNumber(challengeDay(challenge.endDate)) - dayNumber(challengeDay(challenge.startDate)) + 1;
  const counted = Math.min(lost, SCORING_V2.WEIGHT_MAX_PCT_PER_WEEK * Math.ceil(days / 7));
  return Math.round(SCORING_V2.WEIGHT_POINTS_PER_PCT * counted + 1e-9);
}

// The percentage behind scores that are already final, from the weights stored with
// them. Those are not always the weights that were scored: lastWeight may be newer, or
// not from a Weigh-in. If they don't explain the points, the percentage is unknown.
function storedWeightLossPercentage(challenge, p) {
  // Classic scores a Participant with no other weight as 0% lost.
  const weight = p.finalWeight ?? p.lastWeight ?? (challenge.scoringMode === 'v2' ? null : p.startingWeight);
  const lost = percentLost(p.startingWeight, weight);
  if (lost === null || finalPoints(challenge, lost) !== (p.weightLossPoints || 0)) return null;
  return weightLossPercentage(p.startingWeight, weight);
}

module.exports = { weightLossPercentage, storedWeightLossPercentage };
