// Script to fix the date of an existing manual weight entry
// Usage: node scripts/fix-weight-date.js

const mongoose = require('mongoose');
const FitnessHistory = require('../models/FitnessHistory');
const { moveTypedWeight } = require('../services/health/dayOrigins');

const mongoUri = process.env.MONGO_URI || 'mongodb://mongoosedb:27017/fitapp';
const userId = '105044462574652357380';
const oldDateStr = '2026-01-04';
const newDateStr = '2026-01-03';

async function fixWeightDate() {
  try {
    console.log('🔌 Connecting to MongoDB...');
    await mongoose.connect(mongoUri);
    console.log('✅ Connected to MongoDB');

    const oldDate = FitnessHistory.normalizeDate(new Date(oldDateStr + 'T00:00:00'));
    const newDate = FitnessHistory.normalizeDate(new Date(newDateStr + 'T00:00:00'));

    const moved = await moveTypedWeight(userId, oldDate, newDate);
    if (!moved) {
      console.log('❌ No manual entry found for', oldDateStr);
      process.exit(1);
    }
    console.log(`✅ Moved the typed weight from ${oldDateStr} to ${newDateStr}`);

    await mongoose.disconnect();
    console.log('✅ Disconnected from MongoDB');
    process.exit(0);
  } catch (err) {
    console.error('❌ Error:', err);
    await mongoose.disconnect();
    process.exit(1);
  }
}

fixWeightDate();

