const { redactEmail } = require('../utils/redact');
const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const ChallengeParticipant = require('../models/ChallengeParticipant');
const Challenge = require('../models/Challenge');
const User = require('../models/User');
const ChatMessage = require('../models/ChatMessage');
const { officialAt, isOver, scoresAreClosed } = require('../services/scoring/officialResult');
const { leaderboardFor } = require('../services/scoring/leaderboard');
const { pointsHistoryFor } = require('../services/scoring/pointsHistory');
const { isWeightGoal } = require('../services/challengeRules');
const requireSelf = require('../middleware/requireSelf');
const { requireUser, isChallengeAdmin, requireParticipant, requireParticipantOrBot } = require('../middleware/challengeAccess');
const { limitCodeGuesses } = require('../middleware/codeGuessLimit');

// GET leaderboard for a challenge (the bot reads it for Points v2 announcements)
router.get('/:challengeId', requireParticipantOrBot, async (req, res) => {
  try {
    res.json(await leaderboardFor(req.user, req.challenge));
  } catch (err) {
    console.error('Leaderboard error:', err);
    res.status(500).json({ error: 'Failed to fetch leaderboard', details: err.message });
  }
});

// GET the standings in either Scoring Mode, and whether they are the Official Result.
// The bot announces Winners from this. Ranks are shared by ties (1, 1, 3).
router.get('/:challengeId/standings', requireParticipantOrBot, async (req, res) => {
  try {
    const { challenge } = req;
    const rows = await leaderboardFor(req.user, challenge);
    const official = Boolean(challenge.officialResultAt);
    res.json({
      challengeId: challenge._id.toString(),
      challengeName: challenge.name,
      scoringMode: challenge.scoringMode === 'v2' ? 'v2' : 'classic',
      official, // scores are frozen and final
      officialAt: challenge.officialResultAt || officialAt(challenge), // when it became, or will become, official
      winners: official ? rows.filter((r) => r.rank === 1 && r.points > 0).map((r) => r.userId) : [],
      standings: rows.map((r) => ({
        userId: r.userId,
        name: r.name,
        picture: r.picture,
        rank: r.rank,
        points: r.points,
        weightLossPercentage: r.weightLossPercentage,
        breakdown: r.breakdown || { steps: r.stepGoalPoints, weightLoss: r.weightLossPoints },
      })),
    });
  } catch (err) {
    console.error('Standings error:', err);
    res.status(500).json({ error: 'Failed to fetch standings' });
  }
});

// GET a Participant's Points History in a Points v2 Challenge, for anyone in that Challenge
router.get('/:challengeId/participants/:userId/points-history', requireParticipant, async (req, res) => {
  try {
    const history = await pointsHistoryFor(req.user, req.challenge, req.params.userId);
    if (!history) return res.status(404).json({ error: 'No points history for this participant' });
    res.json(history);
  } catch (err) {
    console.error('Points history error:', err);
    res.status(500).json({ error: 'Failed to fetch points history' });
  }
});

// POST to join a challenge as the signed-in user: { challengeCode, startingWeight?, weightGoal? }
router.post('/:challengeId/participants', requireUser, limitCodeGuesses, async (req, res) => {
  const { challengeId } = req.params;
  const userId = req.user.googleId;
  const { challengeCode, startingWeight, weightGoal } = req.body;

  try {
    const challenge = mongoose.isValidObjectId(challengeId) ? await Challenge.findById(challengeId) : null;
    if (!challenge) {
      return res.status(404).json({ error: 'Challenge not found' });
    }
    // The Challenge Code is the only way in; knowing the challenge's ID is not enough.
    if (typeof challengeCode !== 'string' || !challengeCode || challengeCode !== challenge.challengeCode) {
      return res.status(403).json({ error: 'That challenge code is not right' });
    }
    req.codeWasRight();
    const challengeIdStr = challenge._id.toString();

    const user = await User.findOne({ googleId: userId });
    if (!user) {
      return res.status(401).json({ error: 'Sign in again' });
    }

    if (await ChallengeParticipant.exists({ challengeId: challengeIdStr, userId })) {
      return res.status(400).json({ error: 'User is already a participant in this challenge', challenge });
    }
    // Points v2 would score a latecomer on their history, during the 48 hours after the last day.
    if (isOver(challenge)) {
      return res.status(409).json({ error: 'This challenge is over, so nobody can join it any more.' });
    }

    if (!isWeightGoal(weightGoal)) {
      return res.status(400).json({ error: 'Choose to lose or gain weight' });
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
      lastStepCount: 0,
      weightGoal: challenge.scoringMode === 'v2' && weightGoal ? weightGoal : undefined, // Classic only scores weight loss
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
        weightGoal: newParticipant.weightGoal, // the earlier one, for someone rejoining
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

  if (!mongoose.isValidObjectId(challengeId)) {
    return res.status(404).json({ error: 'Challenge not found' });
  }

  const refuse = (status, message) => { throw Object.assign(new Error(message), { status }); };
  try {
    const user = await User.findOne({ googleId: userId });
    const userName = user?.name || 'Unknown User';
    const userEmail = user?.email || '';

    // One transaction that always writes to the Challenge, so it collides with a transfer
    // of the Challenge Admin role to this User (routes/challenge.js) and the Challenge
    // can't end up with an admin who has left.
    let challenge;
    await mongoose.connection.transaction(async (session) => {
      challenge = await Challenge.findOneAndUpdate(
        { _id: challengeId },
        { $pull: { participants: userEmail }, $inc: { __v: 1 } },
        { session } // returns the Challenge as it was, to see whether the email was listed
      );
      if (!challenge) refuse(404, 'Challenge not found');
      // The Official Result keeps everyone in it: without the Winner, the runner-up would win.
      if (scoresAreClosed(challenge)) refuse(409, 'This challenge has its final result, so nobody can leave it any more.');
      if (await isChallengeAdmin(req.user, challenge)) {
        refuse(403, 'You are the Challenge Admin. Make another Participant the Challenge Admin before you leave, or delete the Challenge.');
      }
      const removed = await ChallengeParticipant.findOneAndDelete({ challengeId, userId }, { session });
      // Listed by email but without a participant record is old inconsistent data: clean it up.
      if (!removed && !(userEmail && challenge.participants.includes(userEmail))) {
        refuse(404, 'Participant not found in this challenge');
      }
    });
    console.log(`🚪 ${redactEmail(userEmail)} left challenge ${challengeId}`);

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
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('Error leaving challenge:', err);
    res.status(500).json({ error: 'Failed to leave challenge', details: err.message });
  }
});

module.exports = router;
