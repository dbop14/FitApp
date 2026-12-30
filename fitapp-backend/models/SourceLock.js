const mongoose = require('mongoose');

// The Source Lock of someone who left a Points v2 Challenge, kept so that rejoining
// doesn't reset it. While they are a Participant, ChallengeParticipant.lockedSource is
// the lock. This record grants nothing: it is not a participant record.
// It also keeps their Weight Goal, for the same reason.
const SourceLockSchema = new mongoose.Schema({
  challengeId: { type: String, required: true },
  userId: { type: String, required: true }, // Google ID
  lockedSource: { type: String, required: true },
  weightGoal: { type: String }, // missing if they never chose one
});
SourceLockSchema.index({ challengeId: 1, userId: 1 }, { unique: true });

module.exports = mongoose.model('SourceLock', SourceLockSchema);
