const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const ChatMessage = require('../models/ChatMessage');
const SourceLock = require('../models/SourceLock');

// Delete a Challenge with its Participants, chat and the Source Locks kept for people
// who left. Users and their FitnessHistory
// stay: they belong to the User and may count in other Challenges.
async function deleteChallenge(id) {
  const challengeId = String(id);
  const participants = await ChallengeParticipant.deleteMany({ challengeId });
  const messages = await ChatMessage.deleteMany({ challengeId });
  await SourceLock.deleteMany({ challengeId });
  await Challenge.findByIdAndDelete(challengeId);
  return { participants: participants.deletedCount, messages: messages.deletedCount };
}

module.exports = deleteChallenge;
