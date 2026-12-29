// "Delete my data": removes everything FitApp stored from one source for one User, with
// every copy of it, and ends the connection (docs/adr/0006).
//
// Points, ranks and Weight-loss Percentages of closed Challenges stay as they are. While
// a Challenge still depends on the data, nothing is deleted and the User is told which.
//
//   sourcesWithData(user)                 the sources the User can delete now
//   previewDeletion(googleId, source, o)  what would go and what blocks it; changes nothing
//   deleteSourceData(googleId, source, o) deletes, or throws a DeletionBlocked
//
// `o.unknownWeights`: also delete weights that may have been typed in or synced.
const mongoose = require('mongoose');
const Challenge = require('../../models/Challenge');
const ChallengeParticipant = require('../../models/ChallengeParticipant');
const ChatMessage = require('../../models/ChatMessage');
const FitnessHistory = require('../../models/FitnessHistory');
const User = require('../../models/User');
const { revokeToken } = require('../../utils/googleHealthAuth');
const whoopAuth = require('../../utils/whoopAuth');
const ouraAuth = require('../../utils/ouraAuth');
const { isOuraEnabled } = require('../../config/healthSources');
const { WEEK_LENGTH_DAYS } = require('../../config/scoringV2');
const { freezeIfDue } = require('../scoring/freezeResult');
const { storedWeightLossPercentage } = require('../scoring/weightLoss');
const { toYmd, addDays, challengeDay, hasStarted, isPastOfficialAt, scoresAreClosed } = require('../scoring/officialResult');
const { ACTIVITY_FIELDS, dayOrigins } = require('./dayOrigins');
const { getHealthSourceName, PROFILE_WEIGHT_FIELD } = require('./index');
const { takeTurn } = require('./legacyStorage');
const { isLockedTo } = require('./sourceLock');

// What each source keeps on the User, and how to end its connection.
//   data       only there if the source is, or was, connected
//   other      cleared too, but no sign of a connection
//   connected  whether it can become the active source; never for a Legacy Source
//   revoke     gets a stand-in with the source's fields, and the User as it was before the
//              deletion
//
// Google ends everything a User granted to FitApp when one token is revoked, also grants
// made separately or to another client of the same Cloud project
// (https://developers.google.com/identity/protocols/oauth2/web-server#incrementalAuth). So a
// token isn't revoked while the User still needs the other Google source. Our copy goes.
const SOURCES = {
  'google-health': {
    data: ['googleHealthAccessToken', 'googleHealthRefreshToken', 'googleHealthConnectedAt'],
    other: ['googleHealthTokenExpiry', 'googleHealthLastError'],
    connected: (user) => Boolean(user.googleHealthRefreshToken),
    revoke: async (gone, user) => {
      if (user.dataSource === 'google-fit' && (user.refreshToken || user.accessToken)) return;
      await revokeToken(gone.googleHealthRefreshToken || gone.googleHealthAccessToken);
    },
  },
  whoop: {
    data: ['whoopAccessToken', 'whoopRefreshToken', 'whoopConnectedAt', 'whoopUserId', 'profileWeightLbs'],
    other: ['whoopTokenExpiry', 'whoopLastError', 'whoopOAuthState', 'whoopOAuthStateExpiry'],
    connected: (user) => Boolean(user.whoopRefreshToken),
    revoke: (gone) => whoopAuth.revokeAccess(gone),
  },
  oura: { // works with Oura switched off too
    // The record of agreement counts as data, so someone who agreed but never connected can delete it.
    data: ['ouraAccessToken', 'ouraRefreshToken', 'ouraConnectedAt', 'ouraConsentAt', 'ouraProfileWeightLbs'],
    other: ['ouraTokenExpiry', 'ouraLastError', 'ouraOAuthState', 'ouraOAuthStateExpiry'],
    connected: (user) => isOuraEnabled() && Boolean(user.ouraRefreshToken),
    revoke: (gone) => ouraAuth.revokeAccess(gone),
  },
  'google-fit': { // these tokens are only the Google Fit grant, not the FitApp sign-in
    legacy: true,
    data: ['accessToken', 'refreshToken'],
    other: ['tokenExpiry'],
    connected: () => false,
    revoke: async (gone, user) => {
      if (user.googleHealthRefreshToken || user.googleHealthAccessToken) return;
      await revokeToken(gone.refreshToken || gone.accessToken);
    },
  },
  fitbit: {
    legacy: true,
    data: ['fitbitAccessToken', 'fitbitRefreshToken', 'fitbitUserId'],
    other: ['fitbitTokenExpiry'],
    connected: () => false,
    revoke: async () => {}, // the service is gone, and its tokens with it
  },
};
const isDeletableSource = (source) => Object.hasOwn(SOURCES, source);

const REVOKE_TIMEOUT_MS = 5000;

class DeletionBlocked extends Error {
  constructor(challenges) {
    super('A challenge still uses this data');
    this.challenges = challenges; // [{ challengeId, name }]
  }
}

// --- What would go --------------------------------------------------------------------

// One entry per stored day: which of its three parts go and which stay. Steps and activity
// of unknown origin go: they may be this source's.
function planDays(rows, source, unknownWeights) {
  return rows.map((row) => {
    const origins = dayOrigins(row);
    const part = (origin, unknownGoes) => ({
      goes: origin === source || (origin === 'unknown' && unknownGoes),
      stays: Boolean(origin) && origin !== source && !(origin === 'unknown' && unknownGoes),
    });
    const day = {
      row,
      origins,
      ymd: toYmd(row.date),
      steps: part(origins.stepsSource, true),
      activity: part(origins.activitySource, true),
      weight: part(origins.weightSource, unknownWeights),
    };
    day.isEmpty = ![day.steps, day.activity, day.weight].some((p) => p.stays);
    day.losesActivity = day.steps.goes || day.activity.goes;
    return day;
  });
}

// Copies of a weight, on the User and in Challenges, don't say where they came from. So
// compare them with the stored weights: a copy of one that stays, stays, and a copy of one
// that goes, goes. One that matches neither may be a synced reading that was replaced, or
// a weight that was typed over or set by an App Admin. Its origin is unknown, so the User
// chooses, as with the days.
const isAmong = (weights, value) => weights.some((w) => Math.abs(w - value) < 0.05);
function planWeightCopies(user, participants, days, source, unknownWeights) {
  const kept = days.filter((d) => d.weight.stays).map((d) => d.row.weight);
  const gone = days.filter((d) => d.weight.goes).map((d) => d.row.weight);
  for (const [owner, field] of Object.entries(PROFILE_WEIGHT_FIELD)) {
    if (user[field] > 0) (owner === source ? gone : kept).push(user[field]);
  }

  // The Weigh-in it came from, if known, says more than an equal weight on another day.
  const dayOf = (ymd) => days.find((d) => d.ymd === ymd);
  const goes = (value, ymd) => value > 0 && (
    Boolean(dayOf(ymd)?.weight.goes) || (!isAmong(kept, value) && (isAmong(gone, value) || unknownWeights)));
  // The same with and without the User's tick: a day of unknown origin is counted as a day.
  const isUnknown = (value, ymd) => {
    const day = dayOf(ymd);
    return value > 0 && !day?.weight.goes && day?.origins.weightSource !== 'unknown' && !isAmong([...kept, ...gone], value);
  };

  const copies = [[user.weight], ...participants.flatMap((p) => [[p.startingWeight, p.startingWeightDate], [p.lastWeight], [p.finalWeight]])];
  const unknown = []; // each distinct weight once
  for (const [value, ymd] of copies) if (isUnknown(value, ymd) && !isAmong(unknown, value)) unknown.push(value);
  return { goes, unknownCount: unknown.length };
}

// The days a card about someone's steps, workouts or weight is about, and which part of
// those days it shows. Cards from before keys existed go by when they were posted. For
// weight that is the newest one before that day: the bot then used it whatever its age.
const CARDS = { stepGoalCard: 'steps', goalBonusCard: 'steps', weightLossCard: 'weight' };
function cardIsAbout(card, startDay, days) {
  const key = card.announcementKey?.split(':').at(-1);
  const posted = toYmd(card.timestamp);
  if (card.messageType !== 'weeklyBonusCard') {
    const part = CARDS[card.messageType];
    const ymd = key || (part === 'weight' ? days.findLast((d) => d.row.weight > 0 && d.ymd < posted)?.ymd : posted);
    return (day) => day.ymd === ymd && day[part].goes;
  }
  const week = Number(key ?? card.cardData?.weekIndex ?? NaN);
  const known = startDay && Number.isInteger(week);
  // Without the week it is about: it was posted during that week or on the day after.
  const first = known ? addDays(startDay, week * WEEK_LENGTH_DAYS) : addDays(posted, -WEEK_LENGTH_DAYS);
  const last = known ? addDays(first, WEEK_LENGTH_DAYS - 1) : posted;
  return (day) => first <= day.ymd && day.ymd <= last && day.losesActivity;
}

// Would the deletion change the weights this Challenge scores from, whatever day they are
// from? Classic measures from the Starting Weight to the newest Weight Reading, also one
// from before its first day. Points v2 scores only from days of the Challenge, except for a
// Starting Weight whose Weigh-in has been replaced since.
function losesScoredWeight({ challenge, participant: p }, days, weightGoes) {
  if (!(p.startingWeight > 0)) return false;
  if (weightGoes(p.startingWeight, p.startingWeightDate)) return true;
  if (challenge.scoringMode === 'v2') return false;
  const newest = days.findLast((d) => d.row.weight > 0);
  return newest ? newest.weight.goes : weightGoes(p.lastWeight);
}

// Does this Challenge still need the data? Its result is not in yet, and the User is locked
// to the source there, or would lose a day of it or a weight it scores from. One that is
// past its official moment without autoFreeze never gets a result, so waiting for it would
// never end.
function blocks(participation, days, weightGoes, user, source, now) {
  const { challenge, participant } = participation;
  if (challenge.officialResultAt || !hasStarted(challenge, now)) return false;
  if (!challenge.autoFreeze && isPastOfficialAt(challenge, now)) return false;
  if (challenge.scoringMode === 'v2' && (participant.lockedSource || getHealthSourceName(user)) === source) return true;
  if (losesScoredWeight(participation, days, weightGoes)) return true;
  const start = challengeDay(challenge.startDate);
  const end = challengeDay(challenge.endDate);
  return days.some((day) => (day.losesActivity || day.weight.goes) && start <= day.ymd && (!end || day.ymd <= end));
}

async function loadPlan(googleId, source, { unknownWeights = false, now, session = null }) {
  const user = await User.findOne({ googleId }).session(session);
  const rows = await FitnessHistory.find({ userId: googleId }).sort({ date: 1 }).session(session).lean();
  const days = planDays(rows, source, unknownWeights);

  const records = await ChallengeParticipant.find({ userId: googleId }).session(session).lean();
  const cards = await ChatMessage.find({
    userId: googleId, isBot: true, messageType: { $in: [...Object.keys(CARDS), 'weeklyBonusCard'] },
  }).select('challengeId messageType announcementKey timestamp cardData.weekIndex').session(session).lean();
  const ids = [...records, ...cards].map((r) => r.challengeId).filter((id) => mongoose.isValidObjectId(id));
  const challenges = await Challenge.find({ _id: { $in: ids } }).session(session).lean();
  const byId = new Map(challenges.map((c) => [String(c._id), c]));

  const participations = records.map((participant) => ({ participant, challenge: byId.get(participant.challengeId) }));
  const weightCopies = planWeightCopies(user, records, days, source, unknownWeights);
  return {
    user,
    days,
    weightCopies,
    participations,
    cards: cards.filter((card) => days.some(cardIsAbout(card, challengeDay(byId.get(card.challengeId)?.startDate), days))),
    blocking: participations
      .filter((p) => p.challenge && blocks(p, days, weightCopies.goes, user, source, now))
      .map(({ challenge }) => ({ challengeId: String(challenge._id), name: challenge.name })),
  };
}

// Challenges whose result is due get it first, so they don't block for want of a visit.
async function freezeDue(googleId, now) {
  const ids = (await ChallengeParticipant.find({ userId: googleId }).select('challengeId').lean())
    .map((p) => p.challengeId).filter((id) => mongoose.isValidObjectId(id));
  for (const challenge of await Challenge.find({ _id: { $in: ids } })) {
    try {
      await freezeIfDue(challenge, now);
    } catch (err) { // it stays open, so it blocks if it uses the data
      console.error(`❌ Could not freeze the result of challenge ${challenge._id}:`, err.message);
    }
  }
}

const hasConnectionData = (user, source) => SOURCES[source].data.some((f) => user[f] !== undefined && user[f] !== null);

// Old browser uploads of Google Fit data don't name it: days got the generic label 'sync',
// and a weight that may have been typed on another day is 'unknown'. 'manual' says nothing
// about the steps. A weight stays 'unknown' without the label after a deletion that kept it.
// Copies of unknown origin count too, so that the User can still delete those later.
const mayBeGoogleFit = (row) => {
  const { stepsSource, weightSource } = dayOrigins(row);
  return weightSource === 'unknown' || (stepsSource === 'unknown' && row.source === 'sync');
};

async function sourcesWithData(user) {
  // Encrypted tokens this server can't read any more are data too, so look at what is stored.
  const stored = await User.findById(user._id).lean();
  const rows = await FitnessHistory.find({ userId: user.googleId }).lean();
  const participants = await ChallengeParticipant.find({ userId: user.googleId }).lean();
  const origins = new Set(rows.flatMap((row) => Object.values(dayOrigins(row))));
  const copies = planWeightCopies(stored, participants, planDays(rows, 'google-fit', false), 'google-fit', false);
  if (rows.some(mayBeGoogleFit) || copies.unknownCount) origins.add('google-fit');
  return Object.keys(SOURCES).filter((source) => origins.has(source) || hasConnectionData(stored, source));
}

async function previewDeletion(googleId, source, { unknownWeights = false, now = new Date() } = {}) {
  await freezeDue(googleId, now);
  const { days, weightCopies, cards, blocking } = await loadPlan(googleId, source, { unknownWeights, now });
  const count = (test) => days.filter(test).length;
  return {
    days: count((d) => d.losesActivity),
    unknownDays: count((d) => (d.steps.goes && d.origins.stepsSource === 'unknown') || (d.activity.goes && d.origins.activitySource === 'unknown')),
    weights: count((d) => d.origins.weightSource === source),
    unknownWeights: count((d) => d.origins.weightSource === 'unknown') + weightCopies.unknownCount,
    typedWeights: count((d) => d.origins.weightSource === 'manual'),
    cards: cards.length,
    blocking,
  };
}

// --- Copies ---------------------------------------------------------------------------

function participantUpdate({ participant: p, challenge }, { weightGoes, stepsGo, days, latestWeight, now }) {
  const $set = {};
  const $unset = {};
  const closed = !challenge || scoresAreClosed(challenge, now);
  const dayOf = (ymd) => days.find((d) => d.ymd === ymd);
  if (weightGoes(p.startingWeight, p.startingWeightDate)) {
    Object.assign($unset, { startingWeight: '', startingWeightDate: '' }); // Points v2 finds the first Weigh-in again
  }
  if (weightGoes(p.finalWeight)) $unset.finalWeight = '';
  if (weightGoes(p.lastWeight)) {
    if (closed || !latestWeight) $unset.lastWeight = '';
    else $set.lastWeight = latestWeight;
  }
  if (p.lastStepCount > 0 && stepsGo(p.lastStepCount)) $unset.lastStepCount = '';
  for (const field of ['lastStepDate', 'lastStepPointTimestamp']) {
    if (p[field] && dayOf(toYmd(p[field]))?.steps.goes) $unset[field] = '';
  }
  return { $set, $unset };
}

function dayUpdate({ row, origins, steps, activity, weight, losesActivity }) {
  const $set = {};
  const $unset = { source: '' }; // the old label: what stays gets its own origin instead
  // Open again for a later import. No Challenge that still scores this day is left.
  if (losesActivity || !steps.stays) $unset.finalized = '';
  if (steps.goes) $set.steps = null; // no data, unlike 0
  for (const [part, field] of [[steps, 'stepsSource'], [activity, 'activitySource'], [weight, 'weightSource']]) {
    if (part.stays) $set[field] = origins[field];
    else $unset[field] = '';
  }
  if (activity.goes) for (const field of ACTIVITY_FIELDS) $unset[field] = '';
  if (weight.goes) $unset.weight = '';
  return { updateOne: { filter: { _id: row._id }, update: { $set, $unset } } };
}

// --- Deleting -------------------------------------------------------------------------

async function deleteInTransaction(googleId, source, { unknownWeights, now }, session) {
  // First, so a sync, a leftover write to this User or a second deletion has to wait or
  // start again (see syncHealthHistory).
  await User.updateOne({ googleId }, { $inc: { __v: 1 } }, { session });
  const plan = await loadPlan(googleId, source, { unknownWeights, now, session });
  const { user, days, weightCopies: { goes: weightGoes }, participations, cards, blocking } = plan;
  if (blocking.length) throw new DeletionBlocked(blocking);

  // Closed Challenges keep their percentage once the weights behind it are gone. Only
  // those without a saved one still work it out from the weights.
  for (const { participant: p, challenge } of participations) {
    if (!challenge || !scoresAreClosed(challenge, now) || p.weightLossPercentage !== undefined) continue;
    await ChallengeParticipant.updateOne({ _id: p._id }, { $set: { weightLossPercentage: storedWeightLossPercentage(challenge, p) } }, { session });
  }

  const latestWeight = days.findLast((d) => d.weight.stays)?.row.weight;
  // A step count that equals no day that stays goes with the steps: it may be an earlier
  // count of a day that goes.
  const losesSteps = days.some((d) => d.steps.goes);
  const stepsGo = (value) => losesSteps && !days.some((d) => d.steps.stays && d.row.steps === value);

  // updateOne and bulkWrite skip the hooks that protect closed scores and Finalized Days.
  for (const participation of participations) {
    const update = participantUpdate(participation, { weightGoes, stepsGo, days, latestWeight, now });
    if (Object.keys(update.$set).length || Object.keys(update.$unset).length) {
      await ChallengeParticipant.updateOne({ _id: participation.participant._id }, update, { session });
    }
  }
  const changed = days.filter((d) => !d.isEmpty && (d.losesActivity || d.weight.goes || (d.row.finalized && !d.steps.stays)));
  if (changed.length) await FitnessHistory.bulkWrite(changed.map(dayUpdate), { session });
  // Also days that were already empty: synced, but the source had nothing for them.
  await FitnessHistory.deleteMany({ _id: { $in: days.filter((d) => d.isEmpty).map((d) => d.row._id) } }, { session });
  await ChatMessage.deleteMany({ _id: { $in: cards.map((c) => c._id) } }, { session });

  const { data, other } = SOURCES[source];
  const today = days.find((d) => d.ymd === toYmd(now));
  const $set = { steps: today?.steps.stays ? today.row.steps : 0, dataSource: user.dataSource };
  const $unset = Object.fromEntries([...data, ...other].map((field) => [field, '']));
  if (weightGoes(user.weight)) {
    if (latestWeight) $set.weight = latestWeight;
    else $unset.weight = '';
  }
  if (user.dataSource === source) $unset.lastSync = '';
  // Still locked to it: stay on it (disconnected) so no other source fills in.
  const locked = await isLockedTo(googleId, source, now, { session });
  if (user.dataSource === source && !locked) {
    $set.dataSource = Object.keys(SOURCES).find((s) => s !== source && SOURCES[s].connected(user)) || 'none';
  }
  if ($set.dataSource === 'google-health' && source !== 'google-health') $set.oauthType = 'google';
  if (source === 'google-health' && $set.dataSource !== source) $unset.oauthType = '';
  const $addToSet = SOURCES[source].legacy ? { deletedLegacySources: source } : {};
  await User.updateOne({ googleId }, { $set, $unset, $addToSet }, { session });

  return {
    user,
    result: {
      dataSource: $set.dataSource,
      steps: $set.steps,
      weight: $unset.weight === undefined ? $set.weight ?? user.weight ?? null : null,
      lastSync: $unset.lastSync === undefined ? user.lastSync ?? null : null,
    },
  };
}

// Best effort: our copy is gone either way, and the source may be slow or down.
async function endConnection(user, source) {
  // A stand-in, because refreshing a token to revoke with saves the User it gets.
  const standIn = { googleId: user.googleId, save: async () => {} };
  for (const field of [...SOURCES[source].data, ...SOURCES[source].other]) standIn[field] = user[field];
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(resolve, REVOKE_TIMEOUT_MS); });
  try {
    await Promise.race([SOURCES[source].revoke(standIn, user), timeout]);
  } catch (err) {
    console.warn(`⚠️ Could not end the ${source} connection of ${user.googleId} at the source: ${err.message}`);
  } finally {
    clearTimeout(timer);
  }
}

// All or nothing, so a deletion that fails can simply be tried again.
async function deleteSourceData(googleId, source, { unknownWeights = false, now = new Date() } = {}) {
  await freezeDue(googleId, now);
  let deletion;
  const done = await takeTurn(googleId);
  try {
    await mongoose.connection.transaction(async (session) => {
      deletion = await deleteInTransaction(googleId, source, { unknownWeights, now }, session);
    });
  } finally {
    done();
  }
  await endConnection(deletion.user, source);
  return deletion.result;
}

module.exports = { isDeletableSource, sourcesWithData, previewDeletion, deleteSourceData, DeletionBlocked };
