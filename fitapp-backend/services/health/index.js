// HealthSource: the one place that decides where a user's health data comes from.
// Callers ask getHealthSource(user) / syncHealthHistory(user) and never pick a
// provider themselves. Legacy sources (google-fit, fitbit) still run through their
// existing code for Classic challenges; this module routes the new ones.

const mongoose = require('mongoose');
const FitnessHistory = require('../../models/FitnessHistory');
const User = require('../../models/User');
const { isGoogleHealthEnabled, isWhoopEnabled, isOuraEnabled, SYNC_DAYS } = require('../../config/healthSources');
const { dayNumber, fromDayNumber } = require('../scoring/scoreChallengeV2');
const { startOfDay } = require('../scoring/officialResult');
const {
  ACTIVITY_FIELDS, dayOrigins, hasActivity, hasStepData, hasTypedWeight, keptActivityOrigin,
} = require('./dayOrigins');
const { stillConnected, recordError, lastErrorField } = require('./connection');
const googleHealth = require('./googleHealth');
const whoop = require('./whoop');
const oura = require('./oura');

const APP_TIMEZONE = () => process.env.APP_TIMEZONE || 'America/New_York';

const todayYmd = (now = new Date()) => new Intl.DateTimeFormat('en-CA', {
  timeZone: APP_TIMEZONE(), year: 'numeric', month: '2-digit', day: '2-digit',
}).format(now);

// Which source a user is on: 'google-health' | 'whoop' | 'oura' | 'fitbit' | 'google-fit'.
function getHealthSourceName(user) {
  if (user?.oauthType === 'google' && user.dataSource === 'google-health') return 'google-health';
  return user?.dataSource || 'google-fit';
}

// Adapter object for new-style sources, or null for legacy ones.
function getHealthSource(user) {
  const name = getHealthSourceName(user);
  if (name === 'google-health') return isGoogleHealthEnabled() && (user.googleHealthRefreshToken || user.googleHealthAccessToken) ? googleHealth : null;
  if (name === 'whoop') return isWhoopEnabled() && (user.whoopRefreshToken || user.whoopAccessToken) ? whoop : null;
  if (name === 'oura') return isOuraEnabled() && (user.ouraRefreshToken || user.ouraAccessToken) ? oura : null;
  return null;
}

function isLegacySource(user) {
  return ['google-fit', 'fitbit'].includes(getHealthSourceName(user));
}

// Sources a user may choose today (Oura only while it is switched on). Google Fit and Fitbit
// are legacy only.
const SELECTABLE_SOURCES = ['google-health', 'whoop', 'oura'];

// Server-synced sources (and 'none'): steps never come from the browser for these users.
function isServerSource(user) {
  return [...SELECTABLE_SOURCES, 'none'].includes(user?.dataSource);
}

// Still on a legacy source: should move to a current one.
function shouldSwitchSource(user) {
  return ['google-fit', 'fitbit', 'none'].includes(getHealthSourceName(user));
}

// Legacy Fitbit endpoints were decommissioned on 2026-10-30 (HTTP 410).
function needsReconnect(user) {
  const name = getHealthSourceName(user);
  if (name === 'fitbit' || name === 'none') return true;
  if (name === 'google-health' && (user.googleHealthLastError === 'invalid_grant' || !user.googleHealthRefreshToken)) return true;
  if (name === 'whoop' && (user.whoopLastError === 'invalid_grant' || !user.whoopRefreshToken)) return true;
  if (name === 'oura' && (['invalid_grant', 'permission'].includes(user.ouraLastError) || !user.ouraRefreshToken)) return true;
  return false;
}

// Oura refuses to share data without an active Oura Membership. Reconnecting doesn't help.
function ouraMembershipLapsed(user) {
  return getHealthSource(user)?.name === 'oura' && user.ouraLastError === 'membership';
}

// Combine adapter output into one row per day. `workouts: null` means they couldn't be read,
// so the rows leave activity out and writeRows keeps what the day has.
function buildDailyRows({ steps, weights, workouts }) {
  const rows = new Map();
  const row = (date) => {
    if (!rows.has(date)) rows.set(date, { date });
    return rows.get(date);
  };
  for (const s of steps || []) {
    if (s.steps !== null && s.steps !== undefined) row(s.date).steps = s.steps;
  }
  for (const w of weights || []) row(w.date).weight = w.weightLbs; // sorted by time: latest wins
  for (const w of workouts || []) {
    const r = row(w.date);
    r.effortPoints = (r.effortPoints || 0) + w.effortPoints;
    r.moderateMinutes = (r.moderateMinutes || 0) + w.moderateMinutes;
    r.vigorousMinutes = (r.vigorousMinutes || 0) + w.vigorousMinutes;
    r.strengthSessions = (r.strengthSessions || 0) + (w.isStrength ? 1 : 0);
  }
  // Every day we asked about: no workouts reported means zero effort, not unknown.
  const queriedDays = new Set((steps || []).map((s) => s.date));
  for (const date of queriedDays) {
    const r = row(date);
    if (workouts === null) continue;
    r.effortPoints = r.effortPoints || 0;
    r.moderateMinutes = r.moderateMinutes || 0;
    r.vigorousMinutes = r.vigorousMinutes || 0;
    r.strengthSessions = r.strengthSessions || 0;
  }
  return [...rows.values()].sort((a, b) => a.date.localeCompare(b.date));
}

// The user's most recent stored weight, however old (null if none). Its `source` is
// where the weight came from.
async function latestStoredWeight(userId, { session = null } = {}) {
  const row = await FitnessHistory.findOne({ userId, weight: { $gt: 0 } })
    .sort({ date: -1, updatedAt: -1 }).select('date weight weightSource source').session(session).lean();
  return row ? { weight: row.weight, date: row.date, source: dayOrigins(row).weightSource } : null;
}

// The steps to show for today: null while no source has reported any. `steps` is the User's own
// count, which is 0 from midnight on. For display only: scoring reads the stored days.
async function shownSteps(googleId, steps) {
  if (steps > 0) return steps;
  const row = await FitnessHistory.findOne({ userId: googleId, date: startOfDay(todayYmd()) }).select('steps stepsSource source').lean();
  return row && hasStepData(row) ? 0 : null;
}

// Where the User keeps the last weight each source with an undated profile weight reported.
const PROFILE_WEIGHT_FIELD = { whoop: 'profileWeightLbs', oura: 'ouraProfileWeightLbs' };

// Undated readings (a profile weight) count only when the source's value changed
// since it last reported. Otherwise every sync would log the same weight again,
// and a manual correction on a weigh-in day would be undone by the next day's
// sync. With no previous report, compare with the latest stored weigh-in.
const SAME_WEIGHT_LBS = 0.1;
async function keepChangedWeights(user, weights, source, { session = null } = {}) {
  const dated = weights.filter((w) => !w.undated);
  const undated = weights.filter((w) => w.undated);
  if (!undated.length) return dated;
  const reported = user[PROFILE_WEIGHT_FIELD[source]];
  let last = reported > 0 ? reported : null;
  if (last === null) {
    const stored = await latestStoredWeight(user.googleId, { session });
    last = dated.length ? dated[dated.length - 1].weightLbs : stored?.weight ?? null;
  }
  const kept = [...dated];
  for (const w of undated) {
    if (last === null || Math.abs(last - w.weightLbs) >= SAME_WEIGHT_LBS) {
      kept.push(w);
      last = w.weightLbs;
    }
  }
  return kept;
}

// Write rows to FitnessHistory. Finalized days keep their steps/activity (the
// model drops those writes); a manual weigh-in on a day is never overwritten.
async function writeRows(userId, rows, source, { session = null } = {}) {
  let written = 0;
  for (const r of rows) {
    const date = startOfDay(r.date);
    const existing = await FitnessHistory.findOne({ userId, date }).session(session).lean();
    const set = { updatedAt: new Date() };
    for (const f of ['steps', ...ACTIVITY_FIELDS]) {
      if (r[f] !== undefined) set[f] = r[f];
    }
    // Each origin goes with its own data: a day this source has no steps for keeps the
    // old source's steps and their origin, also when the workouts are now this source's.
    if (r.steps !== undefined) Object.assign(set, { stepsSource: source, ...keptActivityOrigin(existing) });
    if (hasActivity(r)) set.activitySource = source;
    // Nobody reported these 0 steps: they are the default of a day where a weight was typed.
    if (r.steps === undefined && hasActivity(r) && existing?.steps === 0 && !hasStepData(existing)) set.steps = null;
    if (r.weight !== undefined && !hasTypedWeight(existing)) {
      set.weight = r.weight;
      set.weightSource = source;
    }
    // A new day with no step data yet stores null ("no data"), not the schema default of 0.
    const onInsert = { createdAt: new Date() };
    if (set.steps === undefined) onInsert.steps = null;
    await FitnessHistory.findOneAndUpdate(
      { userId, date },
      { $set: set, $setOnInsert: onInsert },
      { upsert: true, new: true, session },
    );
    written++;
  }
  return written;
}

// Pull the last `days` days (including today) for a new-style source and store them.
// Returns { source, rows, today } or null when the user is on a legacy source.
async function syncHealthHistory(user, { days = SYNC_DAYS, now = new Date() } = {}) {
  const adapter = getHealthSource(user);
  if (!adapter) return null;
  const endYmd = todayYmd(now);
  const startYmd = fromDayNumber(dayNumber(endYmd) - (days - 1));
  // A weight or workouts the source doesn't give (`fromSource`) don't stop the rest. The error
  // may also say why (`lastError`), which the User has to see.
  const refusals = [];
  const orWithout = (read, what, fallback) => read.catch((err) => {
    if (!err.fromSource) throw err;
    console.warn(`${err.message}: synced without ${what}`);
    refusals.push(err);
    return fallback;
  });
  const refusedWhy = () => refusals.find((err) => err.lastError)?.lastError;
  const weightRead = orWithout(adapter.getWeights(user, startYmd, endYmd), 'a weight', []);
  const workoutRead = orWithout(adapter.getWorkouts(user, startYmd, endYmd), 'workouts', null);
  const [steps, rawWeights, workouts] = await Promise.all([
    adapter.getDailySteps(user, startYmd, endYmd),
    weightRead,
    workoutRead,
  ]).catch(async (err) => {
    await Promise.allSettled([weightRead, workoutRead]);
    const lastError = err.lastError || refusedWhy();
    if (lastError) await recordError(user, adapter.name, lastError);
    throw err;
  });
  const profileReading = rawWeights.filter((w) => w.undated).at(-1);
  let rows;
  let today;
  const connected = { googleId: user.googleId, ...stillConnected(user, adapter.name) };
  const disconnected = () => Object.assign(new Error(`${adapter.name} was disconnected during the sync`), { code: 'disconnected' });
  let latestWeight;
  let summary;
  // One transaction, because the User may delete this source's data while it syncs
  // (deleteSourceData.js). Both write to the User, so one of them has to wait, and a sync
  // that comes second finds its connection gone and stores nothing.
  await mongoose.connection.transaction(async (session) => {
    // Read again: another sync may have noticed a changed weight since `user` was loaded.
    const stored = await User.findOne(connected).session(session);
    if (!stored) throw disconnected();
    const weights = await keepChangedWeights(stored, rawWeights, adapter.name, { session });
    rows = buildDailyRows({ steps, weights, workouts });
    today = rows.find((r) => r.date === endYmd) || { date: endYmd };
    await writeRows(user.googleId, rows, adapter.name, { session });
    // Current weight = newest stored Weight Reading of any source (a manual entry on a
    // day beats the synced value), so it never goes stale or blank.
    latestWeight = (await latestStoredWeight(user.googleId, { session }))?.weight ?? null;
    // Keep the User summary fields current for existing screens.
    summary = { steps: today.steps ?? user.steps ?? 0, lastSync: now };
    if (latestWeight) summary.weight = latestWeight;
    if (profileReading) summary[PROFILE_WEIGHT_FIELD[adapter.name]] = profileReading.weightLbs;
    // Not user.save(): its hook writes outside the transaction and would wait for it forever.
    const update = { $set: summary };
    if (refusedWhy()) summary[lastErrorField(adapter.name)] = refusedWhy();
    // It answered everything, so whatever was wrong is over.
    else if (!refusals.length) update.$unset = { [lastErrorField(adapter.name)]: '' };
    const { matchedCount } = await User.updateOne(connected, update, { session });
    if (!matchedCount) throw disconnected();
  });
  user.set(summary);
  return { source: adapter.name, rows, today, latestWeight };
}

module.exports = {
  getHealthSource,
  getHealthSourceName,
  PROFILE_WEIGHT_FIELD,
  isLegacySource,
  isServerSource,
  shouldSwitchSource,
  SELECTABLE_SOURCES,
  needsReconnect,
  ouraMembershipLapsed,
  syncHealthHistory,
  buildDailyRows,
  writeRows,
  latestStoredWeight,
  shownSteps,
  keepChangedWeights,
  todayYmd,
};
