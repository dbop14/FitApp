const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const ChatMessage = require('../models/ChatMessage');

// Delete a Challenge with its Participants and chat. Users and their FitnessHistory
// stay: they belong to the User and may count in other Challenges.
async function deleteChallenge(id) {
  const challengeId = String(id);
  const participants = await ChallengeParticipant.deleteMany({ challengeId });
  const messages = await ChatMessage.deleteMany({ challengeId });
  await Challenge.findByIdAndDelete(challengeId);
  return { participants: participants.deletedCount, messages: messages.deletedCount };
}

module.exports = deleteChallenge;
