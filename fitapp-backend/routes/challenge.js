const { redactEmail } = require('../utils/redact');
const express = require('express');
const mongoose = require('mongoose');
// Mounted behind authenticateJWT and requireUser: req.user.googleId is the caller.
const router = express.Router();
const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const ChatMessage = require('../models/ChatMessage');
const SourceLock = require('../models/SourceLock');
const FitnessHistory = require('../models/FitnessHistory');
const User = require('../models/User');
const requireSelf = require('../middleware/requireSelf');
const { requireParticipant, requireChallengeAdmin } = require('../middleware/challengeAccess');
const sdk = require('matrix-js-sdk');
const upload = require('../middleware/upload');
const { isV2, toYmd } = require('../services/scoring/recountV2');
const { applyStartingWeight, whyNotCounted } = require('../services/scoring/startingWeight');
const { checkEdit, fixedFields } = require('../services/challengeRules');
const deleteChallenge = require('../services/deleteChallenge');
const { sourceToLock } = require('../services/health/sourceLock');

// Matrix client for creating rooms - will be authenticated on first use
let matrixClient = null;
let matrixClientInitialized = false;

const initializeMatrixClient = async () => {
  if (matrixClientInitialized && matrixClient) {
    return matrixClient;
  }

  try {
    const botUsername = process.env.BOT_USERNAME || 'fitness_motivator';
    const botPassword = process.env.BOT_PASSWORD;
    const matrixServerName = process.env.MATRIX_SERVER_NAME || 'fitapp.local';
    const matrixUrl = process.env.MATRIX_HOMESERVER_URL || 'http://localhost:8008';
    
    if (!botPassword) {
      console.error('⚠️ BOT_PASSWORD not set, Matrix room creation will fail');
      return null;
    }
    
    const client = sdk.createClient({
      baseUrl: matrixUrl,
    });

    // Login with password authentication
    const response = await client.login('m.login.password', {
      identifier: {
        type: 'm.id.user',
        user: botUsername
      },
      password: botPassword,
    });

    // Set access token from login response
    if (response.access_token) {
      client.setAccessToken(response.access_token);
    } else {
      throw new Error('Login failed: No access token received');
    }
    matrixClient = client;
    matrixClientInitialized = true;
    
    console.log('✅ Matrix client initialized for room creation');
    return client;
  } catch (err) {
    console.error('❌ Matrix client initialization failed:', err.message);
    return null;
  }
};

const leaveMatrixRoom = async (roomId) => {
  try {
    const client = await initializeMatrixClient();
    if (client) await client.leave(roomId);
  } catch (err) {
    console.error('Error leaving Matrix room:', err.message);
  }
};

// Create a new challenge with chat room
router.post('/', async (req, res) => {
  
  try {
    const { 
      name, 
      startDate, 
      endDate, 
      stepGoal, 
      botName, 
      botAvatar, 
      challengeCode, 
      weighInDay,
      startingWeight,
      photo, // Add challenge photo URL
      scoringMode,
    } = req.body;

    // Validate that end date/time is not before start date/time
    if (startDate && endDate) {
      const start = new Date(startDate)
      const end = new Date(endDate)

      if (isNaN(start.getTime()) || isNaN(end.getTime())) {
        return res.status(400).json({ error: 'Invalid start or end date/time' })
      }

      if (end < start) {
        return res.status(400).json({ error: 'End date/time cannot be before start date/time' })
      }
    }

    const user = await User.findOne({ googleId: req.user.googleId });
    if (!user) {
      return res.status(401).json({ error: 'Sign in again' });
    }

    // The creator is the first Challenge Admin and the first Participant.
    const challenge = new Challenge({
      name,
      startDate,
      endDate,
      stepGoal,
      creatorEmail: user.email,
      admin: user.googleId,
      participants: user.email ? [user.email] : [],
      challengeCode: challengeCode || Math.random().toString(36).substring(2, 8).toUpperCase(),
      botName: botName || 'Fitness Motivator',
      botAvatar: botAvatar || '', // the app shows a bot icon when no image URL is set
      scoringMode: scoringMode === 'classic' ? 'classic' : 'v2',
      weighInDay: weighInDay || 'monday',
      autoFreeze: true,
      photo: photo || null // Add challenge photo
    });

    await challenge.save();

    try {
      await ChallengeParticipant.create({
        challengeId: challenge._id.toString(),
        userId: user.googleId,
        startingWeight: null, // set at the first weigh-in
        lastWeight: parseFloat(startingWeight) || user.weight || null, // for display until then
        points: 0,
        lastStepDate: null,
        lastStepCount: 0
      });
    } catch (participantError) {
      // Without a participant record nobody could open the challenge.
      await Challenge.findByIdAndDelete(challenge._id);
      throw participantError;
    }

    // Create Matrix chat room for the challenge
    try {
      // Initialize Matrix client if not already done
      const client = await initializeMatrixClient();
      if (!client) {
        console.error('⚠️ Cannot create Matrix room: client not initialized');
        // Continue without Matrix room
      } else {
        // First, try to resolve existing room alias (in case room was created but ID wasn't saved)
        const matrixServerName = process.env.MATRIX_SERVER_NAME || 'fitapp.local';
        const roomAlias = `#challenge-${challenge._id}:${matrixServerName}`;
        let roomId = null;
        
        try {
          const roomInfo = await client.getRoomIdForAlias(roomAlias);
          if (roomInfo && roomInfo.room_id) {
            console.log(`✅ Found existing Matrix room: ${roomInfo.room_id}`);
            roomId = roomInfo.room_id;
          }
        } catch (aliasErr) {
          // Alias doesn't exist, will create new room
          console.log(`   Room alias doesn't exist, creating new room...`);
        }
        
        // Create room if it doesn't exist
        if (!roomId) {
          const roomOptions = {
            preset: 'public_chat',
            name: `${name} - Fitness Challenge`,
            topic: `Fitness challenge: ${stepGoal} steps daily goal. Duration: ${startDate} to ${endDate}`,
            visibility: 'public'
          };
          
          // Try with alias first
          try {
            roomOptions.room_alias_name = `challenge-${challenge._id}`;
            const createResponse = await client.createRoom(roomOptions);
            // Handle both string (old API) and object (new API) responses
            roomId = typeof createResponse === 'string' ? createResponse : (createResponse.room_id || createResponse);
            console.log(`✅ Created Matrix room: ${roomId}`);
          } catch (createErr) {
            // If alias is taken, create without alias
            if (createErr.data && createErr.data.errcode === 'M_ROOM_IN_USE') {
              console.log(`   Room alias is taken, creating room without alias...`);
              delete roomOptions.room_alias_name;
              const createResponse = await client.createRoom(roomOptions);
              // Handle both string (old API) and object (new API) responses
              roomId = typeof createResponse === 'string' ? createResponse : (createResponse.room_id || createResponse);
              console.log(`✅ Created Matrix room (without alias): ${roomId}`);
            } else {
              throw createErr;
            }
          }
        }
        
        // Update challenge with room ID
        if (roomId) {
          challenge.matrixRoomId = roomId;
          await challenge.save();
          console.log(`✅ Saved Matrix room ID to challenge "${challenge.name}": ${roomId}`);
        } else {
          console.error(`❌ Failed to create Matrix room for challenge "${challenge.name}" - no roomId returned`);
        }
      }
    } catch (matrixError) {
      console.error('❌ Matrix room creation failed:', matrixError.message);
      if (matrixError.data) {
        console.error('   Error details:', JSON.stringify(matrixError.data, null, 2));
      }
      // Continue without Matrix room if it fails
    }

    // Log final challenge state
    console.log(`✅ Challenge created: "${challenge.name}" (ID: ${challenge._id}, Matrix Room: ${challenge.matrixRoomId || 'NONE'})`);

    res.json({ success: true, challenge });
  } catch (error) {
    console.error('Error creating challenge:', error);
    res.status(500).json({ error: 'Failed to create challenge' });
  }
});

// Upload challenge photo (Challenge Admin only, checked before the file is stored)
router.post('/:challengeId/photo', requireChallengeAdmin, (req, res, next) => {
  upload.single('photo')(req, res, (err) => {
    if (err) {
      // Handle multer errors
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'File is too large. Maximum size is 5MB.' });
      }
      if (err.message === 'Only image files are allowed!') {
        return res.status(400).json({ error: 'Only image files are allowed.' });
      }
      return res.status(400).json({ error: err.message || 'File upload error' });
    }
    next();
  });
}, async (req, res) => {
  try {
    const { challengeId } = req.params;
    
    if (!req.file) {
      return res.status(400).json({ error: 'No photo file provided' });
    }

    const challenge = await Challenge.findById(challengeId);
    if (!challenge) {
      return res.status(404).json({ error: 'Challenge not found' });
    }

    // Update challenge with photo URL
    challenge.photo = `/uploads/challenges/${req.file.filename}`;
    await challenge.save();

    res.json({ 
      success: true, 
      photo: challenge.photo,
      message: 'Photo uploaded successfully' 
    });
  } catch (error) {
    console.error('Error uploading photo:', error);
    res.status(500).json({ error: 'Failed to upload photo' });
  }
});

// Update challenge photo (for admin use)
router.put('/:challengeId/photo', requireChallengeAdmin, (req, res, next) => {
  upload.single('photo')(req, res, (err) => {
    if (err) {
      // Handle multer errors
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'File is too large. Maximum size is 5MB.' });
      }
      if (err.message === 'Only image files are allowed!') {
        return res.status(400).json({ error: 'Only image files are allowed.' });
      }
      return res.status(400).json({ error: err.message || 'File upload error' });
    }
    next();
  });
}, async (req, res) => {
  try {
    const { challengeId } = req.params;
    
    if (!req.file) {
      return res.status(400).json({ error: 'No photo file provided' });
    }

    const challenge = await Challenge.findById(challengeId);
    if (!challenge) {
      return res.status(404).json({ error: 'Challenge not found' });
    }

    // Update challenge with new photo URL
    challenge.photo = `/uploads/challenges/${req.file.filename}`;
    await challenge.save();

    res.json({ 
      success: true, 
      photo: challenge.photo,
      message: 'Photo updated successfully' 
    });
  } catch (error) {
    console.error('Error updating photo:', error);
    res.status(500).json({ error: 'Failed to update photo' });
  }
});

// Delete challenge photo
router.delete('/:challengeId/photo', requireChallengeAdmin, async (req, res) => {
  try {
    const { challengeId } = req.params;
    
    const challenge = await Challenge.findById(challengeId);
    if (!challenge) {
      return res.status(404).json({ error: 'Challenge not found' });
    }

    // Remove photo from challenge
    challenge.photo = null;
    await challenge.save();

    res.json({ 
      success: true, 
      message: 'Photo deleted successfully' 
    });
  } catch (error) {
    console.error('Error deleting photo:', error);
    res.status(500).json({ error: 'Failed to delete photo' });
  }
});

// Look up a challenge by its code, for the join screen. The caller is usually not a
// Participant yet, so return only what that screen shows. Joining is
// POST /api/leaderboard/:challengeId/participants, which checks the code again.
router.get('/code/:code', async (req, res) => {
  try {
    const challenge = await Challenge.findOne({ challengeCode: req.params.code })
      .select('name startDate weighInDay scoringMode').lean();
    if (!challenge) {
      return res.status(404).json({ error: 'Challenge not found' });
    }
    res.json({ _id: challenge._id, name: challenge.name, startDate: challenge.startDate, weighInDay: challenge.weighInDay, scoringMode: challenge.scoringMode });
  } catch (error) {
    console.error('Error fetching challenge by code:', error);
    res.status(500).json({ error: 'Failed to fetch challenge' });
  }
});

// Get challenge by ID. fixedFields lists what its Challenge Admin can no longer change.
router.get('/:challengeId', requireParticipant, (req, res) => {
  res.json({ ...req.challenge.toJSON(), fixedFields: fixedFields(req.challenge) });
});

// Participants carry their Challenge's Scoring Mode, and in Points v2 their Source
// Lock. Only possible before the start, so there are no scores to keep.
async function switchScoringMode(challenge) {
  const challengeId = challenge._id.toString();
  // Locks kept for people who left belong to the old mode: everyone's lock starts afresh.
  await SourceLock.deleteMany({ challengeId });
  const participants = await ChallengeParticipant.find({ challengeId }).select('userId').lean();
  for (const { _id, userId } of participants) {
    const update = { $set: { points: 0, stepGoalPoints: 0, weightLossPoints: 0, stepGoalDaysAchieved: 0 } };
    // Each mode sets Starting Weight by its own rule once the Challenge starts.
    update.$unset = { startingWeight: 1, startingWeightDate: 1 };
    if (challenge.scoringMode === 'v2') {
      const user = await User.findOne({ googleId: userId }).select('dataSource oauthType').lean();
      update.$set.scoringMode = 'v2';
      if (user) update.$set.lockedSource = sourceToLock(user);
    } else {
      for (const f of ['scoringMode', 'lockedSource', 'stepPoints', 'goalBonusPoints', 'effortPoints',
        'strengthPoints', 'weeklyPoints', 'totalPoints', 'v2ScoredAt']) update.$unset[f] = 1;
    }
    await ChallengeParticipant.updateOne({ _id }, update);
  }
}

// Update a challenge, or delete it with { _delete: true }
router.put('/:challengeId', requireChallengeAdmin, async (req, res) => {
  const { challenge } = req;
  const challengeId = challenge._id.toString();
  try {
    if (req.body._delete) {
      const deleted = await deleteChallenge(challengeId);
      console.log(`🗑️ Deleted challenge "${challenge.name}" (${challengeId}): ${deleted.participants} participants, ${deleted.messages} messages`);
      if (challenge.matrixRoomId) leaveMatrixRoom(challenge.matrixRoomId); // best effort, not awaited
      return res.json({ message: 'Challenge deleted successfully', deleted: true });
    }

    const { changes, status, error } = checkEdit(challenge, req.body);
    if (error) return res.status(status).json({ error });
    challenge.set(changes);
    const modeChanged = challenge.isModified('scoringMode');
    await challenge.save();
    if (modeChanged) await switchScoringMode(challenge);
    res.json({ message: 'Challenge updated successfully', challenge });
  } catch (error) {
    console.error('Error updating challenge:', error);
    res.status(500).json({ error: 'Failed to update challenge' });
  }
});

// Hand the Challenge Admin role to another Participant: { userId }
router.post('/:challengeId/transfer-admin', requireChallengeAdmin, async (req, res) => {
  const { challenge } = req;
  const { userId } = req.body;
  if (typeof userId !== 'string' || !userId) {
    return res.status(400).json({ error: 'Choose a Participant' });
  }
  if (userId === req.user.googleId) {
    return res.status(400).json({ error: 'You are already the Challenge Admin' });
  }

  const refuse = (status, message) => { throw Object.assign(new Error(message), { status }); };
  try {
    // Leaving also writes to the Challenge, so a transfer and a leave at the same moment
    // collide: MongoDB retries one, and it then sees the other's result.
    let updated;
    await mongoose.connection.transaction(async (session) => {
      updated = await Challenge.findOneAndUpdate(
        // Matches only while the role is still where requireChallengeAdmin found it.
        { _id: challenge._id, admin: challenge.admin || { $in: [null, ''] } },
        { $set: { admin: userId }, $inc: { __v: 1 } },
        { new: true, session }
      );
      if (!updated) refuse(409, 'The Challenge Admin has just changed. Refresh and try again.');
      const target = await ChallengeParticipant.exists({ challengeId: challenge._id.toString(), userId }).session(session);
      if (!target) refuse(400, 'That person is not a Participant in this Challenge');
    });
    res.json({ message: 'Challenge Admin changed', challenge: updated });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Error transferring the Challenge Admin role:', error);
    res.status(500).json({ error: 'Failed to change the Challenge Admin' });
  }
});

// Get participant data for a specific user in a specific challenge
router.get('/:challengeId/participant/:userId', requireParticipant, async (req, res) => {
  try {
    const { challengeId, userId } = req.params;
    
    // Find the participant record
    const participant = await ChallengeParticipant.findOne({ 
      challengeId: challengeId, 
      userId: userId 
    });
    
    if (!participant) {
      return res.status(404).json({ error: 'Participant not found in this challenge' });
    }
    
    // Get the challenge details
    const challenge = await Challenge.findById(challengeId);
    if (!challenge) {
      return res.status(404).json({ error: 'Challenge not found' });
    }
    
    // Get the user details
    const user = await User.findOne({ googleId: userId });
    
    // Check FitnessHistory for the most recent weight entry
    const mostRecentWeightEntry = await FitnessHistory.findOne(
      { userId: userId, weight: { $ne: null } },
      {},
      { sort: { date: -1 } }
    );
    
    // Check if there's a manual entry for today (manual entries take precedence)
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const normalizedDate = FitnessHistory.normalizeDate(today);
    const manualEntryToday = await FitnessHistory.findOne({
      userId: userId,
      date: normalizedDate,
      source: 'manual'
    });
    
    // Determine the most recent weight: 
    // 1. If there's a manual entry for today, use it (manual entries take absolute precedence)
    // 2. Otherwise, use participant.lastWeight if it exists (it reflects the most recent manual submission)
    // 3. Fall back to FitnessHistory if participant.lastWeight is null
    let lastWeight;
    
    if (manualEntryToday && manualEntryToday.weight !== null && manualEntryToday.weight !== undefined) {
      // Manual entry for today exists - use it (manual entries take precedence)
      lastWeight = manualEntryToday.weight;
    } else if (participant.lastWeight !== undefined && participant.lastWeight !== null) {
      // Use participant.lastWeight (it reflects the most recent manual submission or Google Fit sync)
      lastWeight = participant.lastWeight;
    } else if (mostRecentWeightEntry && mostRecentWeightEntry.weight) {
      // No participant.lastWeight, fall back to FitnessHistory
      lastWeight = mostRecentWeightEntry.weight;
    } else {
      // No weight found anywhere, fall back to startingWeight
      lastWeight = participant.startingWeight;
    }
    
    
    // Return participant data with challenge and user context
    res.json({
      participant: {
        _id: participant._id,
        challengeId: participant.challengeId,
        userId: participant.userId,
        startingWeight: participant.startingWeight,
        lastWeight: lastWeight, // Use startingWeight if lastWeight is null
        points: participant.points,
        stepGoalPoints: participant.stepGoalPoints || 0,
        weightLossPoints: participant.weightLossPoints || 0,
        stepGoalDaysAchieved: participant.stepGoalDaysAchieved || 0,
        lastStepDate: participant.lastStepDate,
        lastStepCount: participant.lastStepCount
      },
      challenge: {
        _id: challenge._id,
        name: challenge.name,
        stepGoal: challenge.stepGoal,
        startDate: challenge.startDate,
        endDate: challenge.endDate
      },
      user: user ? {
        name: user.name,
        email: user.email,
        picture: user.picture
      } : null
    });
    
  } catch (error) {
    console.error('Error fetching participant data:', error);
    res.status(500).json({ error: 'Failed to fetch participant data' });
  }
});

// Update participant weight
router.put('/:challengeId/participant/:userId/weight', requireSelf, requireParticipant, async (req, res) => {
  try {
    const { challengeId, userId } = req.params;
    const { weight, date } = req.body; // Accept optional date parameter from frontend

    // Validate weight
    if (!weight || isNaN(parseFloat(weight)) || parseFloat(weight) <= 0) {
      return res.status(400).json({ error: 'Invalid weight value' });
    }

    const weightValue = parseFloat(weight);

    // Find the participant record
    const participant = await ChallengeParticipant.findOne({ 
      challengeId: challengeId, 
      userId: userId 
    });
    
    if (!participant) {
      return res.status(404).json({ error: 'Participant not found in this challenge' });
    }

    // Get the challenge to verify it exists
    const challenge = await Challenge.findById(challengeId);
    if (!challenge) {
      return res.status(404).json({ error: 'Challenge not found' });
    }

    // Update the participant's last weight
    const oldLastWeight = participant.lastWeight;
    participant.lastWeight = weightValue;
    
    // Determine the date to use: use provided date (user's local date) or fall back to server date
    let today;
    if (date) {
      // Parse the date string (YYYY-MM-DD format from frontend)
      // Split the date string and create a date object using local time components
      // This ensures the date is interpreted in the server's local timezone, not UTC
      const [year, month, day] = date.split('-').map(Number);
      today = new Date(year, month - 1, day); // month is 0-indexed in JavaScript
      today.setHours(0, 0, 0, 0);
    } else {
      // Fall back to server date if no date provided
      today = new Date();
      today.setHours(0, 0, 0, 0);
    }
    
    // Points v2 takes Starting Weight and points only from Weigh-ins, once the weight
    // is in the history below. The Classic rules from here on accept any day.
    const v2 = isV2(challenge);
    const notCounted = v2 ? whyNotCounted(challenge, toYmd(today)) : null;

    // If startingWeight is null and this is the first weigh-in day, set it as startingWeight
    // Check if today is the first weigh-in day for this challenge
    const startDate = challenge.startDate ? new Date(challenge.startDate) : null;
    if (startDate) {
      startDate.setHours(0, 0, 0, 0);
    }
    
    // Check if today is a weigh-in day
    const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const todayDayName = dayNames[today.getDay()];
    const isWeighInDay = challenge.weighInDay && challenge.weighInDay.toLowerCase() === todayDayName;
    
    
    // Check if this is the first weigh-in day (on or after start date)
    // IMPORTANT: If startingWeight is null and the challenge has started, 
    // this MUST be treated as the first weigh-in day (user hasn't confirmed starting weight yet)
    let isFirstWeighInDay = false;
    
    
    // CRITICAL FIX: If startingWeight is null and challenge has started, set it as first weigh-in day
    // This ensures startingWeight is set even if today doesn't match the weigh-in day exactly
    if (participant.startingWeight === null || participant.startingWeight === undefined) {
      if (startDate && today >= startDate) {
        // Challenge has started and startingWeight is null - this is the first weigh-in
        isFirstWeighInDay = true;
      }
    } else if (startDate && isWeighInDay && today >= startDate) {
      // StartingWeight exists - check if today is the calculated first weigh-in day
      // Find the first weigh-in day on or after the start date
      const firstWeighInDay = new Date(startDate);
      const startDayName = dayNames[firstWeighInDay.getDay()];
      const weighInDayIndex = dayNames.indexOf(challenge.weighInDay.toLowerCase());
      const startDayIndex = dayNames.indexOf(startDayName);
      
      // Calculate days until first weigh-in day
      let daysUntilWeighIn = (weighInDayIndex - startDayIndex + 7) % 7;
      if (daysUntilWeighIn === 0 && startDayName === challenge.weighInDay.toLowerCase()) {
        // Start date is already a weigh-in day
        daysUntilWeighIn = 0;
      }
      
      firstWeighInDay.setDate(firstWeighInDay.getDate() + daysUntilWeighIn);
      firstWeighInDay.setHours(0, 0, 0, 0);
      
      // Check if today is the first weigh-in day
      isFirstWeighInDay = today.getTime() === firstWeighInDay.getTime();
    } else {
    }
    
    
    // If this is the first weigh-in day, set/update startingWeight
    // This allows updating startingWeight if it was incorrectly set earlier
    if (isFirstWeighInDay && !v2) {
      const oldStartingWeight = participant.startingWeight;
      participant.startingWeight = weightValue;
      if (oldStartingWeight !== weightValue) {
        console.log(`✅ ${oldStartingWeight ? 'Updated' : 'Set'} starting weight on first weigh-in day: ${oldStartingWeight || 'null'} → ${weightValue} lbs`);
      } else {
        console.log(`✅ Starting weight confirmed on first weigh-in day: ${weightValue} lbs`);
      }
    }
    
    // Helper function for weight loss points rounding
    // .5 or higher rounds up, .4 or lower rounds down
    // Ensures points are never negative (minimum 0)
    const roundWeightLossPoints = (percentage) => {
      // Ensure percentage is never negative (safety check)
      const safePercentage = Math.max(0, percentage);
      const decimal = safePercentage % 1;
      if (decimal >= 0.5) {
        return Math.ceil(safePercentage);
      } else {
        return Math.floor(safePercentage);
      }
    };
    
    // Calculate weight loss points continuously throughout the challenge
    if (v2) {
      // Scored by the recount.
    } else if (participant.startingWeight) {
      const totalWeightLost = participant.startingWeight - weightValue;
      const totalPercentLost = Math.max(0, (totalWeightLost / participant.startingWeight) * 100);
      
      // Calculate weight loss points with custom rounding
      const weightLossPoints = roundWeightLossPoints(totalPercentLost);
      participant.weightLossPoints = weightLossPoints;
      
      // Total points = step points + weight loss points (always included)
      const stepPoints = participant.stepGoalPoints || 0;
      participant.points = stepPoints + weightLossPoints;
      
      console.log(`✅ Weight loss points calculated: ${weightLossPoints} (${totalPercentLost.toFixed(2)}% lost)`);
      console.log(`📊 Total points: ${stepPoints} step points + ${weightLossPoints} weight loss = ${participant.points} total`);
      console.log(`📊 Weight update: ${oldLastWeight || 'null'} → ${weightValue} lbs (starting: ${participant.startingWeight} lbs)`);
    } else {
      // No starting weight - only step points count
      const stepPoints = participant.stepGoalPoints || 0;
      participant.points = stepPoints;
      console.log(`📊 Weight updated: ${weightValue.toFixed(1)} lbs (points: ${stepPoints} step points, no starting weight yet)`);
    }

    
    await participant.save();
    

    // Also update the user's weight in the User model
    const user = await User.findOne({ googleId: userId });
    if (user) {
      user.weight = weightValue;
      await user.save();
    }
    
    // Store user name for notification (reuse user variable if available)
    const userName = user?.name || 'A participant';

    // Store historical weight data for the specified date (manual entry)
    // Use the 'today' variable which may be from user's local date or server date
    const historyDate = FitnessHistory.normalizeDate(today);
    
    
    // Check if there's an existing entry for a different date that should be moved
    // This handles the case where the user wants to correct the date of a previous entry
    const existingEntryForDate = await FitnessHistory.findOne({
      userId: userId,
      date: historyDate,
      source: 'manual'
    });
    
    // If there's already a manual entry for this date, update it
    // Otherwise, create a new entry (upsert will handle this)
    const savedEntry = await FitnessHistory.findOneAndUpdate(
      { userId: userId, date: historyDate },
      {
        $set: {
          weight: weightValue,
          source: 'manual',
          updatedAt: new Date()
        },
        $setOnInsert: {
          steps: 0, // Default steps if creating new entry
          createdAt: new Date()
        }
      },
      { upsert: true, new: true }
    );
    

    if (v2) {
      await applyStartingWeight(challenge, participant, { enteredYmd: toYmd(historyDate) });
      await participant.save();
    }

    console.log(`✅ Updated weight for participant ${userId} in challenge ${challengeId}: ${weightValue} lbs`);

    // Send bot notification to all users about the weigh-in
    try {
      if (challenge.matrixRoomId && !notCounted) {
        // Create notification message (userName already retrieved above)
        const botName = challenge.botName || 'Fitness Motivator';
        const notificationMessage = `${userName} has weighed in`;
        
        // Send message to Matrix room
        const client = await initializeMatrixClient();
        if (client) {
          const content = {
            msgtype: 'm.text',
            body: notificationMessage,
          };
          await client.sendEvent(challenge.matrixRoomId, 'm.room.message', content);
          console.log(`✅ Sent weigh-in notification to Matrix room: ${notificationMessage}`);
        }
        
        // Also save to MongoDB so it appears in the app chat
        const chatMessage = new ChatMessage({
          challengeId: challengeId.toString(),
          sender: botName,
          message: notificationMessage,
          isBot: true,
          isSystem: false,
          timestamp: new Date()
        });
        await chatMessage.save();
        console.log(`✅ Saved weigh-in notification to MongoDB`);
      }
    } catch (notificationError) {
      // Don't fail the weight update if notification fails
      console.error('⚠️ Error sending weigh-in notification:', notificationError.message);
    }

    const responseData = {
      success: true,
      // Points v2 only: why this weight won't count, for the app to show.
      ...(notCounted ? { notCounted } : {}),
      participant: {
        userId: participant.userId,
        lastWeight: participant.lastWeight,
        startingWeight: participant.startingWeight,
        points: participant.points,
        weightLossPoints: participant.weightLossPoints || 0
      }
    };
    
    
    res.json(responseData);
    
  } catch (error) {
    console.error('Error updating participant weight:', error);
    res.status(500).json({ error: 'Failed to update participant weight' });
  }
});

// GET /api/challenge/:challengeId/participant/:userId/fitness-history - get your own fitness history
// Own only: it reaches back before the challenge started.
router.get('/:challengeId/participant/:userId/fitness-history', requireSelf, requireParticipant, async (req, res) => {
  try {
    const { challengeId, userId } = req.params;
    const { startDate, endDate, limit } = req.query;
    
    // Verify participant exists
    const participant = await ChallengeParticipant.findOne({ 
      challengeId: challengeId, 
      userId: userId 
    });
    
    if (!participant) {
      return res.status(404).json({ error: 'Participant not found in this challenge' });
    }
    
    const query = { userId: userId };
    
    // Add date range if provided
    if (startDate || endDate) {
      query.date = {};
      if (startDate) {
        query.date.$gte = FitnessHistory.normalizeDate(new Date(startDate));
      }
      if (endDate) {
        const end = FitnessHistory.normalizeDate(new Date(endDate));
        end.setHours(23, 59, 59, 999); // End of day
        query.date.$lte = end;
      }
    }
    
    const limitNum = limit ? parseInt(limit, 10) : 30; // Default to last 30 days
    
    const history = await FitnessHistory.find(query)
      .sort({ date: -1 })
      .limit(limitNum);
    
    res.json({
      participant: {
        userId: participant.userId,
        startingWeight: participant.startingWeight,
        lastWeight: participant.lastWeight
      },
      history: history
    });
  } catch (error) {
    console.error('Error fetching participant fitness history:', error);
    res.status(500).json({ error: 'Failed to fetch fitness history', details: error.message });
  }
});

module.exports = router; 