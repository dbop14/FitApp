// The leaderboard of a Challenge, in either Scoring Mode: one ranked row per Participant.
const { redactEmail } = require('../../utils/redact');
const ChallengeParticipant = require('../../models/ChallengeParticipant');
const FitnessHistory = require('../../models/FitnessHistory');
const User = require('../../models/User');
const { GOAL_BONUS } = require('../../config/scoringV2');
const { freezeIfDue } = require('./freezeResult');
const { scoresAreClosed } = require('./officialResult');
const { weightLossPercentage, storedWeightLossPercentage } = require('./weightLoss');

// The leaderboard as `user` may see it. Actual weights are only in the User's own row:
// nobody else gets them, not even the Challenge Admin or the bot (docs/adr/0004).
async function leaderboardFor(user, challenge) {
  await freezeIfDue(challenge);
  const rows = await buildLeaderboard(challenge);
  return rows.map(({ startingWeight, lastWeight, ...row }) => (
    row.userId === user.googleId ? { ...row, startingWeight, lastWeight } : row));
}

function buildLeaderboard(challenge) {
  if (scoresAreClosed(challenge)) return buildClosedLeaderboard(challenge);
  return challenge.scoringMode === 'v2' ? buildV2Leaderboard(challenge) : buildClassicLeaderboard(challenge);
}

// Highest points first, then by name. Ties share a rank.
function rankRows(rows) {
  rows.sort((a, b) => b.points - a.points || a.name.localeCompare(b.name));
  rows.forEach((row, i) => {
    row.rank = i > 0 && row.points === rows[i - 1].points ? rows[i - 1].rank : i + 1;
  });
  return rows;
}

// Scores of a challenge that is over, exactly as stored. Nothing is recounted.
async function buildClosedLeaderboard(challenge) {
  const participants = await ChallengeParticipant.find({ challengeId: challenge._id.toString() }).lean();
  const users = await User.find({ googleId: { $in: participants.map((p) => p.userId) } }).lean();
  const userMap = Object.fromEntries(users.map((u) => [u.googleId, u]));
  const v2 = challenge.scoringMode === 'v2';
  return rankRows(participants.map((p) => {
    const user = userMap[p.userId];
    return {
      userId: p.userId,
      name: user?.name || 'Unknown User',
      email: user?.email || '',
      picture: user?.picture || null,
      points: p.points || 0,
      totalPoints: p.points || 0,
      stepGoalPoints: p.stepGoalPoints || 0,
      weightLossPoints: p.weightLossPoints || 0,
      stepGoalDaysAchieved: v2 ? (p.goalBonusPoints || 0) / GOAL_BONUS : p.stepGoalDaysAchieved || 0,
      weightLossPercentage: p.weightLossPercentage !== undefined
        ? p.weightLossPercentage : storedWeightLossPercentage(challenge, p),
      startingWeight: p.startingWeight,
      lastWeight: p.finalWeight ?? p.lastWeight ?? p.startingWeight,
      lastStepDate: p.lastStepDate,
      lastStepCount: p.lastStepCount,
      stepGoalAchieved: false,
      stepGoal: challenge.stepGoal || 0,
      currentSteps: user?.steps || 0,
      ...(v2 && {
        scoringMode: 'v2',
        breakdown: {
          steps: p.stepPoints || 0,
          goalBonus: p.goalBonusPoints || 0,
          effort: p.effortPoints || 0,
          strength: p.strengthPoints || 0,
          weekly: p.weeklyPoints || 0,
          weightLoss: p.weightLossPoints || 0,
        },
        today: null,
        weeks: [],
        lockedSource: p.lockedSource || null,
      }),
    };
  }));
}

async function buildClassicLeaderboard(challenge) {
  const challengeId = challenge._id.toString();
  // Get all participants for this challenge
  // We'll calculate final points and sort after processing
  const participants = await ChallengeParticipant.find({ challengeId });

  console.log(`🔍 Found ${participants.length} participants for challenge ${challengeId}`);

  // Fetch user info for each participant
  const userIds = participants.map(p => p.userId);
  console.log(`🔍 Looking up users with IDs:`, userIds);
  
  const users = await User.find({ googleId: { $in: userIds } });
  console.log(`🔍 Found ${users.length} users in database`);
  
  const userMap = {};
  users.forEach(u => { userMap[u.googleId] = u; });

  // Helper function for weight loss points rounding
  const roundWeightLossPoints = (percentage) => {
    const decimal = percentage % 1;
    if (decimal >= 0.5) {
      return Math.ceil(percentage);
    } else {
      return Math.floor(percentage);
    }
  };
  
  // Combine participant and user info, calculate ranks
  // Handle ties: participants with the same points get the same rank
  let currentRank = 1;
  let previousPoints = null;
  
  // Pre-fetch all FitnessHistory entries for all participants to avoid N+1 queries
  const participantUserIds = participants.map(p => p.userId);
  const fitnessHistoryEntries = await FitnessHistory.find({
    userId: { $in: participantUserIds },
    weight: { $ne: null }
  }).sort({ userId: 1, date: -1 });
  
  // Create a map of most recent weight per user
  const mostRecentWeightMap = {};
  fitnessHistoryEntries.forEach(entry => {
    if (!mostRecentWeightMap[entry.userId] || entry.date > mostRecentWeightMap[entry.userId].date) {
      mostRecentWeightMap[entry.userId] = entry;
    }
  });
  
  const leaderboard = participants.map((p, index) => {
    const user = userMap[p.userId];
    
    // Always start with step points (these are earned during the challenge)
    const stepPoints = p.stepGoalPoints || 0;
    let weightLossPoints = p.weightLossPoints || 0;
    let percentage = null;
    
    // Get the most recent weight from FitnessHistory if available
    const mostRecentWeightEntry = mostRecentWeightMap[p.userId];
    let effectiveLastWeight = p.lastWeight;
    
    if (mostRecentWeightEntry && mostRecentWeightEntry.weight) {
      effectiveLastWeight = mostRecentWeightEntry.weight;
    }
    
    // Calculate weight loss points if we have weight data (use most recent weight - users don't need to weigh in daily)
    // If lastWeight is null/undefined, use startingWeight (meaning 0% loss until they weigh in)
    if (p.startingWeight) {
      // Use effectiveLastWeight (from FitnessHistory if available, otherwise participant.lastWeight)
      const weightToUse = effectiveLastWeight !== undefined && effectiveLastWeight !== null ? effectiveLastWeight : p.startingWeight;
      
      percentage = weightLossPercentage(p.startingWeight, weightToUse);
      const totalWeightLost = p.startingWeight - weightToUse;
      const totalPercentLost = Math.max(0, (totalWeightLost / p.startingWeight) * 100);
      const calculatedWeightLossPoints = roundWeightLossPoints(totalPercentLost);
      
      // Update stored weightLossPoints if different (for consistency)
      if (p.weightLossPoints !== calculatedWeightLossPoints) {
        weightLossPoints = calculatedWeightLossPoints;
        p.weightLossPoints = calculatedWeightLossPoints;
        // Also update total points when weight loss points change
        const stepPoints = p.stepGoalPoints || 0;
        p.points = stepPoints + calculatedWeightLossPoints;
        p.save().catch(err => console.error('Error updating weightLossPoints:', err));
      } else {
        weightLossPoints = calculatedWeightLossPoints;
      }
      
      // Ensure lastWeight is set if it was null (use startingWeight as default)
      if (p.lastWeight === undefined || p.lastWeight === null) {
        p.lastWeight = p.startingWeight;
        p.save().catch(err => console.error('Error updating lastWeight:', err));
      }
    }
    
    // Total points = step points + weight loss points (always included)
    const finalPoints = stepPoints + weightLossPoints;
    
    console.log(`📊 ${user?.name || p.userId} - ${stepPoints} step points + ${weightLossPoints} weight loss = ${finalPoints} total`);
    
    // Check if step goal is achieved today
    const stepGoalMet = challenge && user?.steps && (user.steps >= challenge.stepGoal);
    const stepGoalAchieved = stepGoalMet || false;
    
    // Calculate rank - if points are different from previous, update rank
    // If points are the same, keep the same rank (ties)
    if (previousPoints !== null && finalPoints !== previousPoints) {
      currentRank = index + 1;
    } else if (previousPoints === null) {
      currentRank = 1;
    }
    // If points are the same as previous, currentRank stays the same
    
    previousPoints = finalPoints;
    
    // Debug profile picture data
    console.log(`🖼️ Backend profile picture for ${user?.name || 'Unknown'}:`, {
      userId: p.userId,
      userName: user?.name,
      userEmail: redactEmail(user?.email),
      userPicture: user?.picture,
      hasPicture: !!user?.picture,
      userFound: !!user
    });
    
    return {
      userId: p.userId,
      name: user?.name || 'Unknown User',
      email: user?.email || '',
      picture: user?.picture || null, // Include profile picture
      rank: currentRank, // Add rank field
      points: finalPoints, // Final calculated points
      totalPoints: finalPoints, // Alias for compatibility
      stepGoalPoints: p.stepGoalPoints || 0,
      weightLossPoints: weightLossPoints,
      weightLossPercentage: percentage,
      stepGoalDaysAchieved: p.stepGoalDaysAchieved || 0,
      startingWeight: p.startingWeight,
      lastWeight: effectiveLastWeight !== undefined && effectiveLastWeight !== null ? effectiveLastWeight : p.startingWeight, // Use FitnessHistory weight if available, otherwise participant.lastWeight, fallback to startingWeight
      lastStepDate: p.lastStepDate,
      lastStepCount: p.lastStepCount,
      stepGoalAchieved: stepGoalAchieved, // Whether step goal is currently met
      stepGoal: challenge?.stepGoal || 0,
      currentSteps: user?.steps || 0,
    };
  });

  return rankRows(leaderboard);
}

async function buildV2Leaderboard(challenge) {
  const { recountV2Challenge } = require('./recountV2');
  const scored = await recountV2Challenge(challenge);
  const users = await User.find({ googleId: { $in: scored.map((s) => s.participant.userId) } });
  const userMap = Object.fromEntries(users.map((u) => [u.googleId, u]));
  const todayKey = scored[0]?.result.days.at(-1)?.date;
  const rows = scored.map(({ participant: p, result: r }) => {
    const user = userMap[p.userId];
    const today = r.days.find((d) => d.date === todayKey) || null;
    return {
      userId: p.userId,
      name: user?.name || 'Unknown User',
      email: user?.email || '',
      picture: user?.picture || null,
      scoringMode: 'v2',
      points: r.total,
      totalPoints: r.total,
      breakdown: {
        steps: r.categories.steps,
        goalBonus: r.categories.goalBonus,
        effort: r.categories.effort,
        strength: r.categories.strength,
        weekly: r.categories.weekly,
        weightLoss: r.categories.weightLoss,
      },
      today,
      weeks: r.weeks.map((w) => ({ index: w.index, startDate: w.startDate, activeDays: w.activeDays, points: w.points })),
      weightLossPoints: r.categories.weightLoss,
      weightLossPercentage: weightLossPercentage(r.weight.startingWeight, r.weight.latestWeight),
      stepGoalPoints: p.stepGoalPoints || 0,
      stepGoalDaysAchieved: r.days.filter((d) => d.goalBonusPoints > 0).length,
      startingWeight: p.startingWeight,
      lastWeight: r.weight.latestWeight ?? p.lastWeight ?? p.startingWeight,
      lockedSource: p.lockedSource || null,
      stepGoal: challenge.stepGoal || 0,
      stepGoalAchieved: Boolean(today && today.goalBonusPoints > 0),
      currentSteps: user?.steps || 0,
    };
  });
  return rankRows(rows);
}

module.exports = { leaderboardFor };
