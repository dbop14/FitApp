// Records where existing days came from: steps in stepsSource, activity in activitySource,
// weight in weightSource (#44, #45). Days stored before those fields existed have one label.
// Where it can't say, the origin becomes 'unknown'. Steps, activity, weights and the
// old label stay as they are, also on Finalized Days. The label still tells old Google Fit
// uploads apart (sourcesWithData in services/health/deleteSourceData.js).
//
//   node scripts/recordDayOrigins.js            count them, change nothing
//   node scripts/recordDayOrigins.js --apply    record them
//
// Back up MongoDB first. Safe to run twice, and while the app is running.
const mongoose = require('mongoose');
const FitnessHistory = require('../models/FitnessHistory');
const { dayOrigins } = require('../services/health/dayOrigins');

const BATCH = 500;

async function recordDayOrigins({ apply = false, log = console.log } = {}) {
  const days = new Set();
  const counts = { stepsSource: {}, activitySource: {}, weightSource: {} };
  let ops = [];
  // The raw collection: the model would drop the first two on Finalized Days.
  const flush = async () => {
    if (apply && ops.length) await FitnessHistory.collection.bulkWrite(ops, { ordered: false });
    ops = [];
  };

  const rows = FitnessHistory.find({ $or: [{ stepsSource: null }, { activitySource: null }, { weightSource: null }] }).lean().cursor();
  for await (const row of rows) {
    for (const [field, origin] of Object.entries(dayOrigins(row))) {
      if (!origin || row[field]) continue;
      days.add(String(row._id));
      counts[field][origin] = (counts[field][origin] || 0) + 1;
      // Skipped if the app recorded an origin since this day was read.
      ops.push({ updateOne: { filter: { _id: row._id, [field]: null }, update: { $set: { [field]: origin } } } });
    }
    if (ops.length >= BATCH) await flush();
  }
  await flush();

  const list = (c) => Object.entries(c).map(([origin, n]) => `${origin} ${n}`).join(', ') || 'none';
  log(`${days.size} day(s) without a recorded origin.`);
  log(`- steps: ${list(counts.stepsSource)}`);
  log(`- activity: ${list(counts.activitySource)}`);
  log(`- weight: ${list(counts.weightSource)}`);
  log(apply ? 'Recorded.' : 'Dry run: nothing was changed. Add --apply to record them.');
  return { days: days.size, ...counts };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((a) => a !== '--apply')) {
    console.error('Usage: node scripts/recordDayOrigins.js [--apply]');
    process.exit(2);
  }
  await mongoose.connect(process.env.MONGO_URI || 'mongodb://mongoosedb:27017/fitapp');
  try {
    await recordDayOrigins({ apply: args.includes('--apply') });
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('❌ recordDayOrigins failed:', err.message);
    process.exit(1);
  });
}

module.exports = recordDayOrigins;
