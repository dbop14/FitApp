// Freezes a Challenge's scores at its Official Result (docs/adr/0003).
//
// The backend marks every Challenge that has no result yet with autoFreeze. When
// one reaches its official moment, its scores are counted one last time, from data
// up to its last day, and officialResultAt is saved. The hourly job does this, and
// so does opening the leaderboard, whichever comes first.
//
// A Challenge that ended before this code was deployed never got the mark. Its
// scores stay as they are and never become an Official Result.
const Challenge = require('../../models/Challenge');
const ChallengeParticipant = require('../../models/ChallengeParticipant');
const FitnessHistory = require('../../models/FitnessHistory');
const { scoreParticipant, scoreFields } = require('./recountV2');
const { applyStartingWeight } = require('./startingWeight');
const { weightLossPercentage, storedWeightLossPercentage } = require('./weightLoss');
const { toYmd, startOfDay, addDays, challengeDay, officialAt, isPastOfficialAt } = require('./officialResult');

const DEFAULT_STEP_GOAL = 10000;

// Classic's rules, unchanged: a point per day at the Step Goal, plus a point per
// percent of Starting Weight lost, .5 rounding up.
async function finalClassicFields(challenge, participant) {
  const rows = await FitnessHistory.find({
    userId: participant.userId,
    date: { $lt: startOfDay(addDays(challengeDay(challenge.endDate), 1)) },
  }).sort({ date: 1 }).lean();

  const stepGoal = challenge.stepGoal > 0 ? challenge.stepGoal : DEFAULT_STEP_GOAL;
  const firstDay = challengeDay(challenge.startDate);
  const goalDays = new Set(rows.filter((r) => (r.steps || 0) >= stepGoal).map((r) => toYmd(r.date)).filter((d) => d >= firstDay)).size;

  const newest = rows.filter((r) => r.weight > 0).at(-1);
  let weightLossPoints = participant.weightLossPoints || 0;
  if (newest && participant.startingWeight > 0) {
    const percentLost = ((participant.startingWeight - newest.weight) / participant.startingWeight) * 100;
    weightLossPoints = Math.max(0, Math.round(percentLost));
  }
  const fields = {
    stepGoalPoints: goalDays,
    stepGoalDaysAchieved: goalDays,
    weightLossPoints,
    points: goalDays + weightLossPoints,
    finalWeight: newest?.weight ?? participant.lastWeight,
  };
  const { startingWeight } = participant;
  return { ...fields, weightLossPercentage: storedWeightLossPercentage(challenge, { ...fields, startingWeight }) };
}

async function finalV2Fields(challenge, participant) {
  // A first Weigh-in may have arrived since the last recount.
  await applyStartingWeight(challenge, participant, { asOf: officialAt(challenge) });
  const result = await scoreParticipant(challenge, participant, officialAt(challenge));
  const { startingWeight, latestWeight } = result.weight;
  return {
    ...scoreFields(result),
    finalWeight: latestWeight ?? participant.lastWeight,
    weightLossPercentage: weightLossPercentage(startingWeight, latestWeight, participant.weightGoal),
  };
}

async function freeze(id) {
  const challenge = await Challenge.findById(id);
  if (!challenge || challenge.officialResultAt) return challenge?.officialResultAt;
  const participants = await ChallengeParticipant.find({ challengeId: String(id) });
  for (const participant of participants) {
    let fields;
    if (!challengeDay(challenge.startDate)) { // nothing to count from: the stored scores stand
      fields = { weightLossPercentage: storedWeightLossPercentage(challenge, participant) };
    } else if (challenge.scoringMode === 'v2') {
      fields = await finalV2Fields(challenge, participant);
    } else {
      fields = await finalClassicFields(challenge, participant);
    }
    participant.$locals.finalScore = true;
    participant.$locals.v2EngineWrite = true;
    participant.set(fields);
    await participant.save();
  }
  // Last, so a freeze that fails halfway is done again.
  const at = officialAt(challenge);
  await Challenge.updateOne({ _id: id }, { $set: { officialResultAt: at } });
  console.log(`🏁 Official Result of "${challenge.name}" frozen (${participants.length} participants)`);
  return at;
}

const running = new Map(); // one freeze per Challenge at a time

// Freeze this Challenge's scores if its result is due. Updates `challenge` to match.
async function freezeIfDue(challenge, now = new Date()) {
  if (challenge.officialResultAt || !challenge.autoFreeze || !isPastOfficialAt(challenge, now)) return;
  const id = String(challenge._id);
  if (!running.has(id)) running.set(id, freeze(id).finally(() => running.delete(id)));
  challenge.officialResultAt = await running.get(id);
}

// Hourly, and when the backend starts.
async function freezeDueResults(now = new Date()) {
  const open = await Challenge.find({ officialResultAt: null });
  const unmarked = open.filter((c) => !c.autoFreeze && !isPastOfficialAt(c, now)).map((c) => c._id);
  if (unmarked.length) await Challenge.updateMany({ _id: { $in: unmarked } }, { $set: { autoFreeze: true } });
  for (const challenge of open) {
    try {
      await freezeIfDue(challenge, now);
    } catch (err) {
      console.error(`❌ Could not freeze the result of challenge ${challenge._id}:`, err.message);
    }
  }
}

module.exports = { freezeIfDue, freezeDueResults };
