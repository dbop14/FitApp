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
  scoringMode: { type: String, default: 'classic' }, // 'classic' | 'v2' (Points v2)
  officialResultAt: Date // set by the backend once the scores are frozen; read-only here
});

module.exports = mongoose.model('Challenge', ChallengeSchema); 