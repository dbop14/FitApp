// Source lock for Points v2: a participant's health data source is fixed when
// they join a v2 challenge and stays fixed until its result is official, so nobody
// can switch to whichever source reports more. Leaving doesn't end the lock: it moves
// to the SourceLock collection, and rejoining picks it up again.
//
// One exception: legacy sources that are shutting down (fitbit: gone since
// 2026-10-30; google-fit: ends 2026), and people with no source yet, may move once
// to google-health, whoop or oura. The lock then moves with them, and the days already
// scored keep the numbers they were scored on.

const ChallengeParticipant = require('../../models/ChallengeParticipant');
const Challenge = require('../../models/Challenge');
const FitnessHistory = require('../../models/FitnessHistory');
const SourceLock = require('../../models/SourceLock');
const User = require('../../models/User');
const { getHealthSourceName, todayYmd, SELECTABLE_SOURCES } = require('./index');
const { takeTurn } = require('./legacyStorage');
const { startOfDay, challengeDay, hasStarted, isPastOfficialAt } = require('../scoring/officialResult');

// The one-time move. A current source has no entry, so it can't move again.
const UPGRADES = { fitbit: SELECTABLE_SOURCES, 'google-fit': SELECTABLE_SOURCES, none: SELECTABLE_SOURCES };

const LABELS = { 'google-health': 'Google Health', 'google-fit': 'Google Fit', fitbit: 'Fitbit', whoop: 'WHOOP', oura: 'Oura', none: 'no source' };
const sourceLabel = (s) => LABELS[s] || s;

// v2 challenges this user is locked into whose result is not official yet, including
// ones not started yet and ones they have left.
async function getActiveLocks(googleId, now = new Date(), { session = null } = {}) {
  const left = await SourceLock.find({ userId: googleId }).session(session).lean();
  const current = await ChallengeParticipant.find({ userId: googleId, lockedSource: { $exists: true, $ne: null } })
    .select('challengeId lockedSource').session(session).lean();
  // After rejoining, the participant record is the lock and the kept one is out of date.
  const parts = [...new Map([...left, ...current].map((p) => [String(p.challengeId), p])).values()];
  if (parts.length === 0) return [];
  const challenges = await Challenge.find({ _id: { $in: parts.map((p) => p.challengeId) } })
    .select('name endDate scoringMode').session(session).lean();
  const byId = new Map(challenges.map((c) => [String(c._id), c]));
  const locks = [];
  for (const p of parts) {
    const c = byId.get(String(p.challengeId));
    if (!c || c.scoringMode !== 'v2') continue;
    if (isPastOfficialAt(c, now)) continue;
    locks.push({ challengeId: String(c._id), challengeName: c.name, lockedSource: p.lockedSource });
  }
  return locks;
}

// May this user make `toSource` their active source?
// -> { ok, locks, upgrade, message }
async function checkSwitch(googleId, toSource, now = new Date()) {
  const locks = await getActiveLocks(googleId, now);
  const blocking = locks.filter((l) => l.lockedSource !== toSource && !(UPGRADES[l.lockedSource] || []).includes(toSource));
  if (blocking.length) {
    const l = blocking[0];
    return {
      ok: false,
      locks,
      message: `Your data source is locked to ${sourceLabel(l.lockedSource)} until the result of "${l.challengeName}" is official, 48 hours after its last day.`,
    };
  }
  const upgrade = locks.some((l) => l.lockedSource !== toSource);
  return { ok: true, locks, upgrade };
}

// Lock the past days that have steps, from the start of these challenges, so the new
// source's import can't replace scored days with its own numbers. Days without steps
// stay open for it, and so does today.
async function keepScoredDays(googleId, challengeIds, now) {
  const challenges = await Challenge.find({ _id: { $in: challengeIds } }).select('startDate').lean();
  const first = challenges.map((c) => challengeDay(c.startDate)).filter(Boolean).sort()[0];
  if (!first) return;
  await FitnessHistory.updateMany(
    {
      userId: googleId,
      date: { $gte: startOfDay(first), $lt: startOfDay(todayYmd(now)) },
      steps: { $gt: 0 },
      finalized: { $ne: true },
    },
    { $set: { finalized: true } },
  );
}

// After an allowed upgrade, move the lock on every active challenge to the new source.
async function moveLocks(googleId, toSource, now = new Date()) {
  const locks = await getActiveLocks(googleId, now);
  const ids = locks.filter((l) => l.lockedSource !== toSource && (UPGRADES[l.lockedSource] || []).includes(toSource))
    .map((l) => l.challengeId);
  if (ids.length === 0) return 0;
  await keepScoredDays(googleId, ids, now);
  const filter = { userId: googleId, challengeId: { $in: ids } };
  await SourceLock.updateMany(filter, { $set: { lockedSource: toSource } });
  await ChallengeParticipant.updateMany(filter, { $set: { lockedSource: toSource } });
  return ids.length;
}

// Make `toSource` the User's active source, if their locks allow it, and move those locks.
// `prepare(user)` sets what else changes, such as new tokens; if it throws, nothing is saved.
// -> { ok, locks, upgrade, message, user }
//
// All of it in the User's turn and on the User as stored now: of two sources connected at
// the same time, both could otherwise pass the check. Don't ask a source anything in `prepare`.
async function switchSource(googleId, toSource, prepare = () => {}) {
  const done = await takeTurn(googleId);
  try {
    const lock = await checkSwitch(googleId, toSource);
    if (!lock.ok) return lock;
    const user = await User.findOne({ googleId });
    if (!user) throw new Error('User not found');
    prepare(user);
    user.dataSource = toSource;
    await user.save();
    if (lock.upgrade) await moveLocks(googleId, toSource);
    return { ...lock, user };
  } finally {
    done();
  }
}

// Is `source` the locked source of an active v2 challenge for this user?
async function isLockedTo(googleId, source, now = new Date(), { session = null } = {}) {
  return (await getActiveLocks(googleId, now, { session })).some((l) => l.lockedSource === source);
}

// The name of a started v2 challenge that fixes this user's max heart rate, or null. Lowering
// it earns more Effort, so once set it can't change until the result is official.
async function maxHeartRateLockedBy(googleId, now = new Date()) {
  const locks = await getActiveLocks(googleId, now);
  if (locks.length === 0) return null;
  const challenges = await Challenge.find({ _id: { $in: locks.map((l) => l.challengeId) } }).select('name startDate').lean();
  return challenges.find((c) => hasStarted(c, now))?.name || null;
}

// The source to record for a user joining a v2 challenge.
function sourceToLock(user) {
  return getHealthSourceName(user);
}

// Called when a participant record is about to be deleted.
async function keepLockAfterLeaving(participant) {
  const { userId } = participant;
  const challengeId = String(participant.challengeId);
  const challenge = await Challenge.findById(challengeId).select('scoringMode').lean().catch(() => null);
  if (!challenge || challenge.scoringMode !== 'v2') return;
  let { lockedSource } = participant;
  if (!lockedSource) { // joined before locking existed and not recounted since
    const user = await User.findOne({ googleId: userId }).select('dataSource oauthType').lean();
    if (!user) return;
    lockedSource = sourceToLock(user);
  }
  const { weightGoal } = participant;
  await SourceLock.updateOne({ challengeId, userId }, { $set: { lockedSource, ...(weightGoal && { weightGoal }) } }, { upsert: true });
}

// What was kept from an earlier time in this challenge ({ lockedSource, weightGoal }), or null.
async function keptLock(challengeId, userId) {
  return SourceLock.findOne({ challengeId: String(challengeId), userId }).lean();
}

module.exports = { keepLockAfterLeaving, keptLock, getActiveLocks, checkSwitch, switchSource, moveLocks, isLockedTo, maxHeartRateLockedBy, sourceToLock, sourceLabel, UPGRADES };
