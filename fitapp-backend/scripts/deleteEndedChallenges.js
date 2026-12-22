// Deletes every Challenge whose Official Result is due, with its Participants and
// chat: Classic once its last day is over, Points v2 48 hours after that. Written
// to clear out the Challenges that ended before results were frozen (#13). Run
// later, it also deletes Challenges that ended since, frozen results included.
//
//   node scripts/deleteEndedChallenges.js            list them, change nothing
//   node scripts/deleteEndedChallenges.js --delete   delete them
//
// Back up MongoDB first. Users and their FitnessHistory are kept. Matrix rooms are
// left alone. A Challenge without valid dates is listed but never deleted.
process.env.TZ = 'America/New_York';

const mongoose = require('mongoose');
const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const ChatMessage = require('../models/ChatMessage');
const deleteChallenge = require('../services/deleteChallenge');
const { challengeDay, isPastOfficialAt } = require('../services/scoring/officialResult');

async function describe(c) {
  const challengeId = c._id.toString();
  return {
    id: challengeId,
    name: c.name,
    code: c.challengeCode,
    startDate: c.startDate,
    endDate: c.endDate,
    scoringMode: c.scoringMode === 'v2' ? 'Points v2' : 'Classic',
    participants: await ChallengeParticipant.countDocuments({ challengeId }),
    messages: await ChatMessage.countDocuments({ challengeId }),
  };
}

const line = (c) => `- ${c.name} [${c.code}] ${c.startDate} to ${c.endDate}, ${c.scoringMode}, ${c.participants} participants, ${c.messages} messages (${c.id})`;

async function deleteEndedChallenges({ doDelete = false, now = new Date(), log = console.log } = {}) {
  const challenges = await Challenge.find({}).lean();
  const hasDates = (c) => Boolean(challengeDay(c.startDate) && challengeDay(c.endDate));
  const invalid = await Promise.all(challenges.filter((c) => !hasDates(c)).map(describe));
  const ended = await Promise.all(challenges.filter((c) => hasDates(c) && isPastOfficialAt(c, now)).map(describe));

  log(`${ended.length} of ${challenges.length} challenge(s) have ended:`);
  ended.forEach((c) => log(line(c)));
  if (invalid.length) {
    log(`\n${invalid.length} challenge(s) without valid dates, never deleted by this script:`);
    invalid.forEach((c) => log(line(c)));
  }

  if (doDelete) {
    for (const c of ended) await deleteChallenge(c.id);
    log(`\nDeleted ${ended.length} challenge(s).`);
  } else {
    log('\nDry run: nothing was deleted. Add --delete to delete the ended challenges above.');
  }
  return { ended, invalid };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((a) => a !== '--delete')) {
    console.error('Usage: node scripts/deleteEndedChallenges.js [--delete]');
    process.exit(2);
  }
  await mongoose.connect(process.env.MONGO_URI || 'mongodb://mongoosedb:27017/fitapp');
  try {
    await deleteEndedChallenges({ doDelete: args.includes('--delete') });
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('❌ deleteEndedChallenges failed:', err.message);
    process.exit(1);
  });
}

module.exports = deleteEndedChallenges;
