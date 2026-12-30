const mongoose = require('mongoose');

const ChallengeParticipantSchema = new mongoose.Schema({
  challengeId: { type: String, required: true },
  userId: { type: String, required: true },
  startingWeight: { type: Number, required: false }, // Optional for future challenges
  lastWeight: { type: Number },
  lastStepDate: { type: Date },
  lastStepPointTimestamp: { type: Date }, // Timestamp when last step point was earned (used to check for new calendar day)
  lastStepCount: { type: Number },
  points: { type: Number, default: 0 },
  stepGoalPoints: { type: Number, default: 0 }, // Track step goal points separately
  weightLossPoints: { type: Number, default: 0 }, // Track weight loss points separately (calculated at challenge end)
  stepGoalDaysAchieved: { type: Number, default: 0 }, // Track total days step goal was achieved

  // Points v2 (additive; absent on Classic participants). Classic fields above keep
  // their Classic meaning. For v2, `weightLossPoints` holds the v2 weight-loss
  // category and `points` mirrors `totalPoints` so existing sorting keeps working.
  scoringMode: { type: String, enum: ['classic', 'v2'] },
  stepPoints: { type: Number },
  goalBonusPoints: { type: Number },
  effortPoints: { type: Number },
  strengthPoints: { type: Number },
  weeklyPoints: { type: Number },
  totalPoints: { type: Number },
  v2ScoredAt: { type: Date },
  startingWeightDate: { type: String }, // 'YYYY-MM-DD' of the Weigh-in that set startingWeight
  // Data source locked for the life of a v2 challenge (set on join).
  lockedSource: { type: String },
  // Weight Goal, chosen on joining and never changed. Missing means 'lose'. For 'gain',
  // weightLossPoints and weightLossPercentage hold the points and percentage for gaining.
  weightGoal: { type: String, enum: ['lose', 'gain'], immutable: true },
  finalWeight: { type: Number }, // the weight behind the Official Result; lastWeight keeps following new readings
  // Saved with the Official Result, so it outlives the weights behind it. Null: there was
  // nothing to work it out from. Missing: frozen before it was saved.
  weightLossPercentage: { type: Number }
});

// Classic code paths load and save participants without knowing the scoring mode.
// For v2 participants, only the v2 engine may change the scored fields; any other
// save keeps their stored values. Classic participants are unaffected.
const V2_PROTECTED_FIELDS = ['points', 'weightLossPoints'];
ChallengeParticipantSchema.post('init', function (doc) {
  doc.$locals.v2Original = Object.fromEntries(V2_PROTECTED_FIELDS.map((f) => [f, doc[f]]));
});
ChallengeParticipantSchema.pre('save', function (next) {
  if (this.scoringMode === 'v2' && !this.isNew && !this.$locals.v2EngineWrite && this.$locals.v2Original) {
    for (const f of V2_PROTECTED_FIELDS) {
      if (this.isModified(f)) this.set(f, this.$locals.v2Original[f]);
    }
  }
  next();
});

// Once a Challenge's result is due, only the freeze (services/scoring/freezeResult.js)
// may write scores. Many routes and jobs save participants, so it is enforced here:
// any other save keeps the rest of its changes but leaves these fields alone.
const SCORE_FIELDS = [
  'points', 'stepGoalPoints', 'weightLossPoints', 'stepGoalDaysAchieved', 'stepPoints', 'goalBonusPoints',
  'effortPoints', 'strengthPoints', 'weeklyPoints', 'totalPoints', 'startingWeight',
  'startingWeightDate', 'finalWeight', 'weightLossPercentage',
];
ChallengeParticipantSchema.post('init', function (doc) {
  doc.$locals.loadedScore = Object.fromEntries(SCORE_FIELDS.map((f) => [f, doc[f]]));
});
ChallengeParticipantSchema.pre('save', async function () {
  if (this.isNew || this.$locals.finalScore || !this.$locals.loadedScore) return;
  const modified = SCORE_FIELDS.filter((f) => this.isModified(f));
  if (modified.length === 0) return;
  const Challenge = require('./Challenge');
  const challenge = await Challenge.findById(this.challengeId).select('endDate scoringMode officialResultAt').lean().catch(() => null);
  if (!challenge || !require('../services/scoring/officialResult').scoresAreClosed(challenge)) return;
  for (const f of modified) {
    this.set(f, this.$locals.loadedScore[f]);
    this.unmarkModified(f); // don't write it: the frozen score may be newer than what was loaded
  }
});

// Leaving keeps the lock, so rejoining can't reset it. Covers findByIdAndDelete, which
// every route and script that removes one Participant uses. Deleting a whole Challenge
// uses deleteMany and removes the kept locks too.
ChallengeParticipantSchema.pre('findOneAndDelete', async function () {
  const participant = await this.model.findOne(this.getFilter()).lean();
  if (participant) await require('../services/health/sourceLock').keepLockAfterLeaving(participant);
});

// Joining a v2 challenge locks the participant's data source (see
// services/health/sourceLock.js). Done here so every join path gets it.
ChallengeParticipantSchema.pre('save', async function () {
  if (!this.isNew || this.lockedSource) return;
  const Challenge = require('./Challenge');
  const challenge = await Challenge.findById(this.challengeId).select('scoringMode').lean().catch(() => null);
  if (!challenge || challenge.scoringMode !== 'v2') return;
  const User = require('./User');
  const user = await User.findOne({ googleId: this.userId }).select('dataSource oauthType').lean();
  if (!user) return;
  this.scoringMode = 'v2';
  const { keptLock, sourceToLock } = require('../services/health/sourceLock');
  const kept = await keptLock(this.challengeId, this.userId);
  this.lockedSource = kept?.lockedSource || sourceToLock(user);
  if (kept?.weightGoal) this.weightGoal = kept.weightGoal;
});

// Add unique compound index to prevent duplicate participants
ChallengeParticipantSchema.index({ challengeId: 1, userId: 1 }, { unique: true });

module.exports = mongoose.model('ChallengeParticipant', ChallengeParticipantSchema);