const mongoose = require('mongoose');

// Read-only here: the backend writes these. Only the fields the bot reads.
const FitnessHistorySchema = new mongoose.Schema({
  userId: { type: String, required: true, index: true }, // Google ID
  date: { type: Date, required: true, index: true }, // start of the day in APP_TIMEZONE
  weight: { type: Number } // lbs; missing or null if not recorded that day
}, { autoIndex: false });

module.exports = mongoose.model('FitnessHistory', FitnessHistorySchema);
