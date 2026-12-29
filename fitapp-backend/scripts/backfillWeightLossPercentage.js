// Saves the Weight-loss Percentage of Challenges whose Official Result was frozen
// before percentages were saved (#41). Changes nothing else: points and ranks stay.
//
//   node scripts/backfillWeightLossPercentage.js            count them, change nothing
//   node scripts/backfillWeightLossPercentage.js --apply    save them
//
// Safe to run twice: a Participant who already has a saved percentage is skipped, even
// if it is empty (null) because there was nothing to work it out from.
const mongoose = require('mongoose');
const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const { storedWeightLossPercentage } = require('../services/scoring/weightLoss');

async function backfillWeightLossPercentage({ apply = false, log = console.log } = {}) {
  const official = await Challenge.find({ officialResultAt: { $ne: null } }).lean();
  const totals = { missing: 0, saved: 0 };
  for (const challenge of official) {
    const notSaved = { weightLossPercentage: { $exists: false } };
    const participants = await ChallengeParticipant.find({ challengeId: challenge._id.toString(), ...notSaved }).lean();
    if (participants.length === 0) continue;
    let unknown = 0;
    for (const p of participants) {
      const weightLossPercentage = storedWeightLossPercentage(challenge, p);
      if (weightLossPercentage === null) unknown++;
      if (!apply) continue;
      const res = await ChallengeParticipant.updateOne({ _id: p._id, ...notSaved }, { $set: { weightLossPercentage } });
      totals.saved += res.modifiedCount;
    }
    totals.missing += participants.length;
    // Never print a weight or a percentage.
    log(`- ${challenge.name} (${challenge._id}): ${participants.length} participant(s) without a saved percentage, ${unknown} of them unknown`);
  }
  log(`${totals.missing} participant(s) in ${official.length} challenge(s) with an Official Result had no saved percentage.`);
  log(apply ? `Saved ${totals.saved}.` : 'Dry run: nothing was changed. Add --apply to save them.');
  return totals;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((a) => a !== '--apply')) {
    console.error('Usage: node scripts/backfillWeightLossPercentage.js [--apply]');
    process.exit(2);
  }
  await mongoose.connect(process.env.MONGO_URI || 'mongodb://mongoosedb:27017/fitapp');
  try {
    await backfillWeightLossPercentage({ apply: args.includes('--apply') });
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('❌ backfillWeightLossPercentage failed:', err.message);
    process.exit(1);
  });
}

module.exports = backfillWeightLossPercentage;
