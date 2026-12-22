// Source lock for Points v2: a participant's health data source is fixed when
// they join a v2 challenge and stays fixed until its result is official, so nobody
// can switch to whichever source reports more. Leaving doesn't end the lock: it moves
// to the SourceLock collection, and rejoining picks it up again.
//
// One exception: legacy sources that are shutting down (fitbit: gone since
// 2026-10-30; google-fit: ends 2026) may move once to google-health, which
// replaces both. The lock then moves with them.

const ChallengeParticipant = require('../../models/ChallengeParticipant');
const Challenge = require('../../models/Challenge');
const SourceLock = require('../../models/SourceLock');
const { FINALIZE_AFTER_HOURS } = require('../../config/scoringV2');
const { dayNumber } = require('../scoring/scoreChallengeV2');
const { getHealthSourceName } = require('./index');
const { toYmd } = require('../scoring/recountV2');

// Legacy sources may move once to Google Health. Someone with no source yet may
// connect either new source once.
const UPGRADES = { fitbit: ['google-health'], 'google-fit': ['google-health'], none: ['google-health', 'whoop'] };

const LABELS = { 'google-health': 'Google Health', 'google-fit': 'Google Fit', fitbit: 'Fitbit', whoop: 'WHOOP', none: 'no source' };
const sourceLabel = (s) => LABELS[s] || s;

// Is a v2 result official: have FINALIZE_AFTER_HOURS passed since the last day ended?
// Counted in calendar days in APP_TIMEZONE, so a clock change doesn't move it.
function isResultOfficial(challenge, now = new Date()) {
  if (!challenge.endDate) return false;
  return dayNumber(toYmd(now)) - dayNumber(String(challenge.endDate).slice(0, 10)) > FINALIZE_AFTER_HOURS / 24;
}

// v2 challenges this user is locked into whose result is not official yet, including
// ones not started yet and ones they have left.
async function getActiveLocks(googleId, now = new Date()) {
  const left = await SourceLock.find({ userId: googleId }).lean();
  const current = await ChallengeParticipant.find({ userId: googleId, lockedSource: { $exists: true, $ne: null } })
    .select('challengeId lockedSource').lean();
  // After rejoining, the participant record is the lock and the kept one is out of date.
  const parts = [...new Map([...left, ...current].map((p) => [String(p.challengeId), p])).values()];
  if (parts.length === 0) return [];
  const challenges = await Challenge.find({ _id: { $in: parts.map((p) => p.challengeId) } })
    .select('name endDate scoringMode').lean();
  const byId = new Map(challenges.map((c) => [String(c._id), c]));
  const locks = [];
  for (const p of parts) {
    const c = byId.get(String(p.challengeId));
    if (!c || c.scoringMode !== 'v2') continue;
    if (isResultOfficial(c, now)) continue;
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

// After an allowed upgrade, move the lock on every active challenge to the new source.
async function moveLocks(googleId, toSource, now = new Date()) {
  const locks = await getActiveLocks(googleId, now);
  const ids = locks.filter((l) => l.lockedSource !== toSource && (UPGRADES[l.lockedSource] || []).includes(toSource))
    .map((l) => l.challengeId);
  if (ids.length === 0) return 0;
  const filter = { userId: googleId, challengeId: { $in: ids } };
  await SourceLock.updateMany(filter, { $set: { lockedSource: toSource } });
  await ChallengeParticipant.updateMany(filter, { $set: { lockedSource: toSource } });
  return ids.length;
}

// Is `source` the locked source of an active v2 challenge for this user?
async function isLockedTo(googleId, source, now = new Date()) {
  return (await getActiveLocks(googleId, now)).some((l) => l.lockedSource === source);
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
    const User = require('../../models/User');
    const user = await User.findOne({ googleId: userId }).select('dataSource oauthType').lean();
    if (!user) return;
    lockedSource = sourceToLock(user);
  }
  await SourceLock.updateOne({ challengeId, userId }, { $set: { lockedSource } }, { upsert: true });
}

// The source kept from an earlier time in this challenge, or null.
async function keptLock(challengeId, userId) {
  const kept = await SourceLock.findOne({ challengeId: String(challengeId), userId }).lean();
  return kept ? kept.lockedSource : null;
}

module.exports = { keepLockAfterLeaving, keptLock, isResultOfficial, getActiveLocks, checkSwitch, moveLocks, isLockedTo, sourceToLock, sourceLabel, UPGRADES };
