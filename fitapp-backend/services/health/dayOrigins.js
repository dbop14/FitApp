// Where a day in a User's history came from. Its steps, its activity (workouts) and its
// weight each have their own origin: `stepsSource`, `activitySource` and `weightSource`.
//
// Days stored before those fields existed have one label for all three, `source`, and a
// typed weight replaced it. It is still read for whichever origin is missing, so old
// days work before and after scripts/recordDayOrigins.js. Nothing writes it any more.

const FitnessHistory = require('../../models/FitnessHistory');

const DATA_SOURCES = ['google-fit', 'fitbit', 'google-health', 'whoop', 'oura'];
const LEGACY_SOURCES = ['google-fit', 'fitbit']; // these never reported activity
const ACTIVITY_FIELDS = ['effortPoints', 'moderateMinutes', 'vigorousMinutes', 'strengthSessions'];

const hasActivity = (row) => ACTIVITY_FIELDS.some((f) => row[f] > 0);

// 0 steps can be a real count, or only the default on a day where a weight was typed.
function hasStepData(row) {
  if (row.steps > 0) return true;
  if (row.steps !== 0) return false;
  return DATA_SOURCES.includes(row.stepsSource) || Boolean(row.source && row.source !== 'manual');
}
// The same rule as a query.
const HAS_STEP_DATA = {
  steps: { $ne: null },
  $or: [
    { steps: { $gt: 0 } },
    { stepsSource: { $in: DATA_SOURCES } },
    { source: { $nin: [null, 'manual'] } },
  ],
};

// -> { stepsSource, activitySource, weightSource }, each null when the day has no such
// data. The old labels 'manual' and 'sync' don't say where steps came from, and 'sync'
// could replace 'manual', so those are 'unknown'.
function dayOrigins(row) {
  const label = DATA_SOURCES.includes(row.source) ? row.source : 'unknown';
  // Without an origin of its own, activity came with the steps, if their source reports any.
  const withSteps = row.stepsSource || label;
  return {
    stepsSource: hasStepData(row) ? withSteps : null,
    activitySource: hasActivity(row) ? row.activitySource || (LEGACY_SOURCES.includes(withSteps) ? 'unknown' : withSteps) : null,
    weightSource: row.weight > 0 ? row.weightSource || (row.source === 'manual' ? 'manual' : label) : null,
  };
}

const hasTypedWeight = (row) => Boolean(row) && dayOrigins(row).weightSource === 'manual';
// The same rule as a query. It uses $or, so combine it with another $or through $and.
const TYPED_WEIGHT = {
  weight: { $gt: 0 },
  $or: [{ weightSource: 'manual' }, { weightSource: null, source: 'manual' }],
};

// What to store with new steps, so that activity kept from before keeps its origin.
const keptActivityOrigin = (existing) => (
  existing && hasActivity(existing) ? { activitySource: dayOrigins(existing).activitySource } : {});

// The update that stores synced data on a day. `existing` is the stored day, if any.
// Leave steps or weight undefined to keep what is stored; a weight of null clears it.
// A typed weight always stays.
function syncedDay(existing, { steps, stepsSource, weight, weightSource }) {
  const update = { $set: { updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } };
  if (steps !== undefined) Object.assign(update.$set, { steps, stepsSource, ...keptActivityOrigin(existing) });
  if (weight === undefined || hasTypedWeight(existing)) return update;
  if (weight > 0) {
    Object.assign(update.$set, { weight, weightSource });
  } else {
    update.$set.weight = null;
    update.$unset = { weightSource: '' };
  }
  return update;
}

// Where a weight uploaded by the browser came from. It reads Google Fit, but with today's
// steps it also sends back a weight the app already had, and that isn't Google Fit's.
async function uploadedWeightSource(userId, date, existing, weight, profileWeight) {
  if (existing && existing.weight === weight) return dayOrigins(existing).weightSource;
  if (date < FitnessHistory.normalizeDate(new Date())) return 'google-fit';
  const latest = await FitnessHistory.findOne({ userId, weight: { $gt: 0 } }).sort({ date: -1 }).lean();
  if (latest && latest.weight === weight) {
    const { weightSource } = dayOrigins(latest);
    // Typed on another day. Calling it typed here would keep out this day's real weight.
    return weightSource === 'manual' ? 'unknown' : weightSource;
  }
  return profileWeight === weight ? 'unknown' : 'google-fit';
}

// Move a typed weight to another day. Each day keeps its own steps and activity.
// Returns the day it moved to, or null if no weight was typed on `from`.
async function moveTypedWeight(userId, from, to) {
  const old = await FitnessHistory.findOne({ userId, date: from, ...TYPED_WEIGHT }).lean();
  if (!old) return null;
  const moved = await FitnessHistory.findOneAndUpdate(
    { userId, date: to },
    {
      $set: { weight: old.weight, weightSource: 'manual', updatedAt: new Date() },
      $setOnInsert: { steps: 0, createdAt: new Date() },
    },
    { upsert: true, new: true },
  );
  if (hasStepData(old) || hasActivity(old)) {
    await FitnessHistory.updateOne({ _id: old._id }, { $set: { updatedAt: new Date() }, $unset: { weight: '', weightSource: '' } });
  } else {
    await FitnessHistory.deleteOne({ _id: old._id });
  }
  return moved;
}

module.exports = {
  ACTIVITY_FIELDS, dayOrigins, hasStepData, hasActivity, keptActivityOrigin, hasTypedWeight, HAS_STEP_DATA, TYPED_WEIGHT, syncedDay, uploadedWeightSource, moveTypedWeight,
};
