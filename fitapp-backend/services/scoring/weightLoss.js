// The Weight-loss Percentage, or in Points v2 the Weight Progress: all that other
// Participants see of someone's weight (docs/adr/0004). Always give it the weights the
// points came from. Weight Progress is stored and sent as weightLossPercentage, and its
// points as weightLossPoints, also for someone gaining: weightGoal says which it is.
const SCORING_V2 = require('../../config/scoringV2');
const { dayNumber, weightProgress, weightPoints } = require('./scoreChallengeV2');
const { challengeDay } = require('./officialResult');

const progress = (startingWeight, weight, weightGoal) => (
  startingWeight > 0 && weight > 0 ? weightProgress(startingWeight, weight, weightGoal) : null);

// One decimal, never below 0. Null when there is nothing to work it out from.
function weightLossPercentage(startingWeight, weight, weightGoal = 'lose') {
  const pct = progress(startingWeight, weight, weightGoal);
  return pct === null ? null : Math.round(pct * 10) / 10;
}

// The points a percentage earns in a Challenge that is over.
function finalPoints(challenge, pct, weightGoal) {
  if (challenge.scoringMode !== 'v2') return Math.round(pct);
  const days = dayNumber(challengeDay(challenge.endDate)) - dayNumber(challengeDay(challenge.startDate)) + 1;
  return weightPoints(pct, days, SCORING_V2, weightGoal).points;
}

// The percentage behind scores that are already final, from the weights stored with
// them. Those are not always the weights that were scored: lastWeight may be newer, or
// not from a Weigh-in. If they don't explain the points, the percentage is unknown.
function storedWeightLossPercentage(challenge, p) {
  // Classic has no Weight Goal, and scores a Participant with no other weight as 0% lost.
  const weightGoal = challenge.scoringMode === 'v2' ? p.weightGoal : 'lose';
  const weight = p.finalWeight ?? p.lastWeight ?? (challenge.scoringMode === 'v2' ? null : p.startingWeight);
  const pct = progress(p.startingWeight, weight, weightGoal);
  if (pct === null || finalPoints(challenge, pct, weightGoal) !== (p.weightLossPoints || 0)) return null;
  return weightLossPercentage(p.startingWeight, weight, weightGoal);
}

module.exports = { weightLossPercentage, storedWeightLossPercentage };
