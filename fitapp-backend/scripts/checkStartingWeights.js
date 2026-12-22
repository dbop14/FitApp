// Lists Points v2 participants whose Starting Weight was stored before it had to come
// from a Weigh-in, and differs from their first Weigh-in. Changes nothing by default.
//
//   node scripts/checkStartingWeights.js            list them
//   node scripts/checkStartingWeights.js --apply    use the first Weigh-in instead and recount
//
// --apply changes scores in running challenges.
const mongoose = require('mongoose');
const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const { recountV2Participant, toYmd } = require('../services/scoring/recountV2');
const { findFirstWeighIn } = require('../services/scoring/startingWeight');

async function checkStartingWeights({ apply = false, now = new Date(), log = console.log } = {}) {
  const found = [];
  for (const challenge of await Challenge.find({ scoringMode: 'v2' })) {
    const over = Boolean(challenge.endDate) && String(challenge.endDate).slice(0, 10) < toYmd(now);
    const participants = await ChallengeParticipant.find({
      challengeId: challenge._id.toString(), startingWeight: { $gt: 0 }, startingWeightDate: null,
    });
    for (const p of participants) {
      const first = await findFirstWeighIn(challenge, p.userId, now);
      if (first && first.weight === p.startingWeight) continue;
      found.push({ challengeId: p.challengeId, userId: p.userId, stored: p.startingWeight, firstWeighIn: first, over });
      log(`"${challenge.name}"${over ? ' (over)' : ''} user ${p.userId}: stored ${p.startingWeight}, first Weigh-in ${first ? `${first.weight} on ${first.date}` : 'none yet'}`);
      if (apply && !over) {
        p.startingWeight = null; // the recount sets it from the first Weigh-in, if there is one
        await p.save();
        await recountV2Participant(challenge, p, now);
      }
    }
  }
  log(`${found.length} found. ${apply ? 'Running challenges updated; finished ones left alone.' : 'Nothing changed.'}`);
  return found;
}

module.exports = { checkStartingWeights };

if (require.main === module) {
  mongoose.connect(process.env.MONGO_URI || 'mongodb://localhost:27017/fitapp')
    .then(() => checkStartingWeights({ apply: process.argv.includes('--apply') }))
    .then(() => mongoose.disconnect())
    .catch((err) => { console.error(err.message); process.exit(1); });
}
