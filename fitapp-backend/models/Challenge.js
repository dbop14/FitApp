const mongoose = require('mongoose');

const ChallengeSchema = new mongoose.Schema({
  name: String,
  startDate: String,
  endDate: String,
  stepGoal: Number,
  botName: String,
  botAvatar: String,
  challengeCode: String,
  participants: [String],
  creatorEmail: String, // who created it; gives no rights unless `admin` is missing (old challenges)
  admin: String, // Google ID of the current Challenge Admin
  weighInDay: String,
  matrixRoomId: String,
  photo: String, // Challenge profile photo URL
  // Points v2 (additive): existing challenges have no value and read as 'classic'.
  scoringMode: { type: String, enum: ['classic', 'v2'], default: 'classic' },
  // Official Result (services/scoring/freezeResult.js)
  autoFreeze: { type: Boolean }, // its scores freeze when the result is due; not set if it ended before freezing existed
  officialResultAt: { type: Date } // when the result became official; only set once the scores are frozen
});

module.exports = mongoose.model('Challenge', ChallengeSchema);