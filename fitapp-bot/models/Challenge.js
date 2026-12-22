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
  creatorEmail: String,
  admin: String, // Admin/creator user ID (Google ID)
  weighInDay: String,
  matrixRoomId: String,
  photo: String, // Challenge profile photo URL
  scoringMode: { type: String, default: 'classic' }, // 'classic' | 'v2' (Points v2)
  officialResultAt: Date // set by the backend once the scores are frozen; read-only here
});

module.exports = mongoose.model('Challenge', ChallengeSchema); 