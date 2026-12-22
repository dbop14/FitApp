const { redactEmail } = require('../utils/redact');
const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const ChallengeParticipant = require('../models/ChallengeParticipant');
const Challenge = require('../models/Challenge');
const User = require('../models/User');
const ChatMessage = require('../models/ChatMessage');
const FitnessHistory = require('../models/FitnessHistory');
const requireSelf = require('../middleware/requireSelf');
const { requireUser, requireParticipantOrBot } = require('../middleware/challengeAccess');

// GET leaderboard for a challenge (the bot reads it for Points v2 announcements)
router.get('/:challengeId', requireParticipantOrBot, async (req, res) => {
  const { challengeId } = req.params;
  try {
    // Points v2 challenges are scored by the engine; Classic continues below unchanged.
    const v2Challenge = await Challenge.findById(challengeId).catch(() => null);
    if (v2Challenge && v2Challenge.scoringMode === 'v2') {
      return res.json(await buildV2Leaderboard(v2Challenge));
    }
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

    // Get challenge to check if it's ended and get step goal
    const challenge = await Challenge.findById(challengeId);
    const challengeEnded = challenge && challenge.endDate ? new Date() >= new Date(challenge.endDate) : false;
    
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

    // Sort leaderboard by final points (descending), then by name for ties
    leaderboard.sort((a, b) => {
      if (b.points !== a.points) {
        return b.points - a.points; // Higher points first
      }
      return a.name.localeCompare(b.name); // Alphabetical for ties
    });
    
    // Recalculate ranks after sorting
    leaderboard.forEach((entry, index) => {
      if (index === 0 || entry.points !== leaderboard[index - 1].points) {
        entry.rank = index + 1;
      } else {
        entry.rank = leaderboard[index - 1].rank; // Same rank for ties
      }
    });
    
    console.log(`📊 Returning leaderboard with ${leaderboard.length} entries`);
    res.json(leaderboard);
  } catch (err) {
    console.error('Leaderboard error:', err);
    res.status(500).json({ error: 'Failed to fetch leaderboard', details: err.message });
  }
});

async function buildV2Leaderboard(challenge) {
  const { recountV2Challenge } = require('../services/scoring/recountV2');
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
  rows.sort((a, b) => (b.points !== a.points ? b.points - a.points : a.name.localeCompare(b.name)));
  rows.forEach((row, i) => {
    row.rank = i === 0 || row.points !== rows[i - 1].points ? i + 1 : rows[i - 1].rank;
  });
  return rows;
}

// POST to join a challenge as the signed-in user: { challengeCode, startingWeight? }
router.post('/:challengeId/participants', requireUser, async (req, res) => {
  const { challengeId } = req.params;
  const userId = req.user.googleId;
  const { challengeCode, startingWeight } = req.body;

  try {
    const challenge = mongoose.isValidObjectId(challengeId) ? await Challenge.findById(challengeId) : null;
    if (!challenge) {
      return res.status(404).json({ error: 'Challenge not found' });
    }
    // The Challenge Code is the only way in; knowing the challenge's ID is not enough.
    if (typeof challengeCode !== 'string' || !challengeCode || challengeCode !== challenge.challengeCode) {
      return res.status(403).json({ error: 'That challenge code is not right' });
    }
    const challengeIdStr = challenge._id.toString();

    const user = await User.findOne({ googleId: userId });
    if (!user) {
      return res.status(401).json({ error: 'Sign in again' });
    }

    if (await ChallengeParticipant.exists({ challengeId: challengeIdStr, userId })) {
      return res.status(400).json({ error: 'User is already a participant in this challenge', challenge });
    }

    // startingWeight stays null until it is confirmed at the first weigh-in
    const validStartingWeight = null;
    
    // Get lastWeight from provided startingWeight or user's current weight, or null
    let validLastWeight = null;
    if (startingWeight && !isNaN(parseFloat(startingWeight))) {
      validLastWeight = parseFloat(startingWeight);
    } else if (user.weight) {
      validLastWeight = user.weight;
    }

    // Create new participant
    const newParticipant = new ChallengeParticipant({
      challengeId: challengeIdStr,
      userId,
      startingWeight: validStartingWeight, // Always null until confirmed on first weigh-in day
      lastWeight: validLastWeight, // Can be set for display, but startingWeight stays null
      points: 0,
      stepGoalPoints: 0,
      weightLossPoints: 0,
      stepGoalDaysAchieved: 0,
      lastStepDate: null,
      lastStepCount: 0
    });

    await newParticipant.save();
    console.log(`✅ Created ChallengeParticipant record for ${redactEmail(user.email)} in challenge ${challengeIdStr}`);

    // Update the Challenge model's participants array
    if (user.email && !challenge.participants.includes(user.email)) {
      challenge.participants.push(user.email);
      await challenge.save();
    }

    console.log(`✅ Added participant to challenge: ${redactEmail(user.email)} (${userId})`);

    // Note: Welcome card messages are now handled by the fitapp-bot service
    // The bot will detect new participants and send a welcomeCard automatically
    // This prevents duplicate messages and ensures consistent card formatting

    res.status(201).json({
      message: 'Participant added successfully',
      participant: {
        userId,
        name: user.name,
        email: user.email,
        picture: user.picture, // Include picture in response
        startingWeight,
        points: 0
      },
      challenge // now a Participant, so the app can open it
    });

  } catch (err) {
    console.error('Error adding participant:', err);
    console.error('Error stack:', err.stack);
    res.status(500).json({ 
      error: 'Failed to add participant', 
      details: err.message,
      stack: process.env.NODE_ENV === 'development' ? err.stack : undefined
    });
  }
});

// DELETE to remove a participant from a challenge (leave challenge)
router.delete('/:challengeId/participants/:userId', requireSelf, async (req, res) => {
  const { challengeId, userId } = req.params;

  console.log(`🚪 User ${userId} attempting to leave challenge ${challengeId}`);

  try {
    // Get the challenge to check if user is admin
    const Challenge = require('../models/Challenge');
    const challenge = await Challenge.findById(challengeId);
    
    if (!challenge) {
      console.log(`❌ Challenge ${challengeId} not found`);
      return res.status(404).json({ 
        error: 'Challenge not found',
        details: `No challenge exists with ID: ${challengeId}`
      });
    }

    console.log(`✅ Found challenge: "${challenge.name}" (admin: ${challenge.admin})`);

    // Check if user is the admin (admin cannot leave)
    if (challenge.admin === userId) {
      console.log(`❌ Admin ${userId} cannot leave challenge - must delete instead`);
      return res.status(403).json({ 
        error: 'Challenge admin cannot leave the challenge. Please transfer admin rights or delete the challenge instead.' 
      });
    }

    // Find the participant record
    const participant = await ChallengeParticipant.findOne({ challengeId, userId });
    
    if (!participant) {
      console.log(`❌ No participant record found for user ${userId} in challenge ${challengeId}`);
      
      // Check if user exists in challenge participants array (data inconsistency)
      const user = await User.findOne({ googleId: userId });
      const userEmail = user?.email;
      
      if (userEmail && challenge.participants.includes(userEmail)) {
        console.log(`🔧 Found user in participants array but no ChallengeParticipant record - cleaning up`);
        challenge.participants = challenge.participants.filter(email => email !== userEmail);
        await challenge.save();
        console.log(`✅ Removed ${redactEmail(userEmail)} from challenge participants array`);
        
        return res.json({ 
          message: 'User removed from challenge (cleaned up inconsistent data)',
          userName: user?.name,
          userEmail: userEmail
        });
      }
      
      return res.status(404).json({ 
        error: 'Participant not found in this challenge',
        details: `User ${userId} is not a participant in challenge ${challengeId}`
      });
    }

    // Get user info for the response
    const user = await User.findOne({ googleId: userId });
    const userName = user?.name || 'Unknown User';
    const userEmail = user?.email || '';

    console.log(`👤 Removing participant: ${userName} (${redactEmail(userEmail)}) with ${participant.points} points`);

    // Remove participant record
    await ChallengeParticipant.findByIdAndDelete(participant._id);
    console.log(`✅ Deleted ChallengeParticipant record for ${userName}`);

    // Update challenge participants array
    if (challenge.participants.includes(userEmail)) {
      challenge.participants = challenge.participants.filter(email => email !== userEmail);
      await challenge.save();
      console.log(`✅ Updated challenge participants array, removed: ${redactEmail(userEmail)}`);
    } else {
      console.log(`⚠️ User ${redactEmail(userEmail)} was not in challenge participants array`);
    }

    // Add leave message to chat (plain text, not a card)
    try {
      const botName = challenge.botName || 'Fitness Motivator';
      const leaveMessageText = `${userName} has left the ${challenge.name} challenge. We'll miss you!`;
      
      const leaveMessage = new ChatMessage({
        challengeId,
        sender: botName,
        message: leaveMessageText,
        messageType: 'text',
        isBot: true,
        timestamp: new Date()
      });
      
      await leaveMessage.save();
      console.log(`✅ Added leave message for ${userName} in challenge ${challenge.name}`);
    } catch (chatErr) {
      console.error('Error adding leave message:', chatErr);
      // Don't fail the participant removal if leave message fails
    }

    res.json({
      message: 'Successfully left the challenge',
      participant: {
        userId,
        name: userName,
        email: userEmail
      }
    });

  } catch (err) {
    console.error('Error leaving challenge:', err);
    res.status(500).json({ error: 'Failed to leave challenge', details: err.message });
  }
});

module.exports = router;
