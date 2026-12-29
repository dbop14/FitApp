const { redactEmail } = require('../utils/redact');
const express = require('express');
const router = express.Router();
const User = require('../models/User');
const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const FitnessHistory = require('../models/FitnessHistory');
const { google } = require('googleapis');
const { broadcastUserUpdate } = require('./realtime');
const { ensureValidGoogleTokens } = require('../utils/googleAuth');
const { fetchFitbitData, syncFitbitHistory } = require('../services/fitbitService');
const { kgToLbs } = require('../utils/weightConversion');
const { hasTypedWeight, TYPED_WEIGHT, syncedDay, uploadedWeightSource } = require('../services/health/dayOrigins');
const { storing, hasDeleted, refuseDeleted } = require('../services/health/legacyStorage');

// Everything here is the signed-in user's own data. Only the bot may act for someone else.
const notYours = (res) => res.status(403).json({ error: 'Not allowed for this user' });
router.use((req, res, next) => {
  const claimed = [req.query.googleId, req.body && req.body.googleId].filter((id) => id !== undefined);
  if (req.user.isBot || claimed.every((id) => id === req.user.googleId)) return next();
  return notYours(res);
});
router.param('googleId', (req, res, next, googleId) => (
  req.user.isBot || googleId === req.user.googleId ? next() : notYours(res)
));

// The bot may sync anyone but needs nobody's weight, so its replies carry none (docs/adr/0004).
const WEIGHT_FIELDS = ['weight', 'profileWeightLbs'];
router.use((req, res, next) => {
  if (!req.user.isBot) return next();
  const send = res.json.bind(res);
  res.json = (body) => send(JSON.parse(JSON.stringify(body, (key, value) => (WEIGHT_FIELDS.includes(key) ? undefined : value))));
  next();
});

// POST /api/user/userdata - upsert user fitness data
router.post('/userdata', (req, res) => storing(async (startStoring) => {
  // Writes steps and weight: the signed-in user's own data only (the bot may sync anyone).
  if (!req.user.isBot && (!req.body || req.body.googleId !== req.user.googleId)) {
    return res.status(403).json({ error: 'Not allowed for this user' });
  }
  const { googleId, name, email, picture, steps, challengeIds, date } = req.body;
  let { weight } = req.body;
  if (!googleId) {
    return res.status(400).json({ error: 'Missing googleId' });
  }

  try {
    await startStoring(googleId, 'google-fit'); // the browser reads Google Fit
    // Server-synced sources are the authority for steps; ignore browser-pushed Google Fit data.
    if (steps !== undefined) {
      const owner = await User.findOne({ googleId }).select('dataSource oauthType').lean();
      if (owner && ['google-health', 'whoop', 'oura', 'none', 'fitbit'].includes(owner.dataSource)) {
        return res.status(409).json({ error: `Steps for this user come from ${owner.dataSource}`, ignored: true });
      }
    }

    // Check if user already exists to preserve custom profile picture
    const existingUser = await User.findOne({ googleId });
    
    // Store historical data - use provided date or default to today
    const targetDate = date ? FitnessHistory.normalizeDate(new Date(date)) : FitnessHistory.normalizeDate(new Date());
    const dateStr = targetDate.toISOString().split('T')[0];
    
    // Check if this is today's data or historical data
    const today = FitnessHistory.normalizeDate(new Date());
    const isToday = targetDate.getTime() === today.getTime();
    const existing = await FitnessHistory.findOne({ userId: googleId, date: targetDate }).lean();
    // A weight typed for this day wins over the uploaded one
    if (hasTypedWeight(existing)) weight = isToday ? existing.weight : undefined;
    
    // Only update user's current steps/weight if this is today's data
    // Historical data should only update FitnessHistory, not the user's current state
    const updateFields = {
      name,
      lastSync: new Date()
    };
    
    // Only update picture if:
    // 1. User doesn't exist (new user), OR
    // 2. User exists but has no picture, OR
    // 3. User's current picture is NOT a custom picture (data URL)
    // Custom pictures start with "data:image" and should never be overwritten by Google
    const isCustomPicture = existingUser?.picture && existingUser.picture.startsWith('data:image');
    if (!existingUser || !existingUser.picture || !isCustomPicture) {
      updateFields.picture = picture;
    }
    // Otherwise, preserve the existing custom picture (data URL)
    
    if (isToday) {
      // For today's data, update user's current steps and weight
      updateFields.steps = steps;
      updateFields.weight = weight;
      console.log(`🔄 Updating user's current data for ${redactEmail(email)}: steps=${steps}, weight=${weight}`);
    } else {
      // For historical data, preserve existing user steps/weight (don't overwrite with historical values)
      console.log(`📅 Historical data for ${redactEmail(email)} on ${dateStr}: steps=${steps}, weight=${weight} - NOT updating user's current state`);
    }
    
    const user = await User.findOneAndUpdate(
      { googleId },
      // The stored email comes only from Google sign-in: it decides challenge membership.
      { $set: updateFields, ...(req.user.email && { $setOnInsert: { email: req.user.email } }) },
      { upsert: true, new: true }
    );

    if (isToday) {
      console.log(`🔄 Updated user data for ${redactEmail(email)}: steps=${steps}, weight=${weight}`);
    }
    
    console.log(`📊 Storing fitness history for ${redactEmail(email)} on ${dateStr}: steps=${steps}, weight=${weight}`);
    
    // Historical dates: backfill/GET are source of truth. Do not overwrite with lower (preserve)
    // or higher (client Sync can inflate); only allow filling missing days.
    let stepsToSave = steps || 0;
    let weightToSave = weight ?? null;
    if (!isToday) {
      if (existing) {
        if (existing.steps > stepsToSave) {
          stepsToSave = existing.steps;
          console.log(`🛡️ POST /userdata: preserving higher steps for ${dateStr}: ${existing.steps} (ignored ${steps || 0})`);
        } else if (existing.steps < stepsToSave) {
          stepsToSave = existing.steps;
          console.log(`🛡️ POST /userdata: not inflating steps for ${dateStr}: keeping ${existing.steps} (ignored client ${steps || 0})`);
        }
        if ((weightToSave === null || weightToSave === undefined) && existing.weight != null) {
          weightToSave = existing.weight;
        }
      }
    }
    
    // The browser reads Google Fit. Steps kept from before keep their origin.
    const keepsSteps = !isToday && existing && stepsToSave === existing.steps;
    await FitnessHistory.findOneAndUpdate(
      { userId: googleId, date: targetDate },
      syncedDay(existing, {
        steps: steps === undefined || keepsSteps ? undefined : stepsToSave,
        stepsSource: 'google-fit',
        weight: weightToSave,
        weightSource: weightToSave > 0 ? await uploadedWeightSource(googleId, targetDate, existing, weightToSave, existingUser?.weight) : undefined
      }),
      { upsert: true }
    );
    console.log(`✅ Stored fitness history for ${redactEmail(email)} on ${dateStr}: steps=${stepsToSave}, weight=${weightToSave ?? 'null'}`);

    let pointsUpdates = [];
    
    // If no challengeIds provided, find all challenges where user is a participant
    let challengesToProcess = [];
    if (Array.isArray(challengeIds) && challengeIds.length > 0) {
      challengesToProcess = challengeIds;
    } else {
      // Find all challenges where this user is a participant
      const userParticipations = await ChallengeParticipant.find({ userId: googleId });
      
      // Filter out orphaned records (challenges that no longer exist)
      const validChallengeIds = [];
      for (const participation of userParticipations) {
        const challenge = await Challenge.findById(participation.challengeId);
        if (!challenge) {
          console.log(`⚠️ Challenge ${participation.challengeId} not found for ${redactEmail(email)} - removing orphaned participant record`);
          // Delete orphaned participant record
          await ChallengeParticipant.findByIdAndDelete(participation._id);
          console.log(`🗑️ Deleted orphaned participant record for challenge ${participation.challengeId}`);
          continue;
        }
        validChallengeIds.push(participation.challengeId);
      }
      
      challengesToProcess = validChallengeIds;
      console.log(`🔍 Found ${challengesToProcess.length} valid challenges for user ${redactEmail(email)}`);
    }

    for (const challengeId of challengesToProcess) {
      const challenge = await Challenge.findById(challengeId);
      if (!challenge) {
        console.log(`⚠️ Challenge ${challengeId} not found`);
        continue;
      }
      
      // Find or create ChallengeParticipant using googleId
      let participant = await ChallengeParticipant.findOne({ challengeId, userId: googleId });
      if (!participant) {
        console.log(`⚠️ No participant record found for user ${redactEmail(email)} in challenge ${challengeId}`);
        continue;
      }

      let pointsEarned = 0;
      
      // Helper functions for point calculation (same as in index.js)
      const roundWeightLossPoints = (percentage) => {
        const decimal = percentage % 1;
        if (decimal >= 0.5) {
          return Math.ceil(percentage);
        } else {
          return Math.floor(percentage);
        }
      };
      
      // Application timezone for day-boundary calculations
      const APP_TIMEZONE = process.env.APP_TIMEZONE || 'America/New_York';

      const getDayKey = (date, timeZone = APP_TIMEZONE) => {
        const zoned = new Date(date.toLocaleString('en-US', { timeZone }));
        zoned.setHours(0, 0, 0, 0);
        return zoned.getTime();
      };

      const isNewCalendarDay = (lastPointDate) => {
        if (!lastPointDate) return true;
        const todayKey = getDayKey(new Date());
        const lastKey = getDayKey(new Date(lastPointDate));
        return todayKey > lastKey;
      };
      
      // Weight loss points - calculate continuously throughout the challenge
      // Use last recorded weight if current weight is not available (users don't need to weigh in daily)
      // If we have a new valid weight from the request, update lastWeight
      // This ensures we use the freshest data from Sync (Google Fit/Fitbit)
      if (participant.startingWeight) {
        if (weight !== undefined && weight !== null && weight > 0) {
          participant.lastWeight = weight;
        }

        // If lastWeight is not set, try to get the most recent weight from history
        if ((participant.lastWeight === undefined || participant.lastWeight === null)) {
          const mostRecentWeight = await FitnessHistory.findOne(
            { userId: googleId, weight: { $ne: null } },
            {},
            { sort: { date: -1 } }
          );
          
          if (mostRecentWeight && mostRecentWeight.weight) {
            participant.lastWeight = mostRecentWeight.weight;
          }
        }
        
        // Use lastWeight for calculation
        const currentWeight = participant.lastWeight;
        
        if (currentWeight !== undefined && currentWeight !== null) {
          // Calculate weight loss points continuously
          const totalWeightLost = participant.startingWeight - currentWeight;
          const totalPercentLost = Math.max(0, (totalWeightLost / participant.startingWeight) * 100);
          
          // Calculate weight loss points with custom rounding
          const expectedWeightLossPoints = roundWeightLossPoints(totalPercentLost);
          const currentWeightLossPoints = participant.weightLossPoints || 0;
          
          // Update weight loss points if they've changed
          if (expectedWeightLossPoints !== currentWeightLossPoints) {
            const pointsDifference = expectedWeightLossPoints - currentWeightLossPoints;
            participant.weightLossPoints = expectedWeightLossPoints;
            
            // Calculate total points: step points + weight loss points
            const stepPoints = participant.stepGoalPoints || 0;
            participant.points = stepPoints + expectedWeightLossPoints;
            
            if (pointsDifference > 0) {
              pointsEarned += pointsDifference;
              console.log(`🏆 Weight loss points updated: +${pointsDifference} (${totalPercentLost.toFixed(2)}% lost)`);
            }
            console.log(`📊 Total points: ${stepPoints} step points + ${expectedWeightLossPoints} weight loss = ${participant.points} total`);
          } else {
            // Weight loss points unchanged, but ensure total points are correct
            const stepPoints = participant.stepGoalPoints || 0;
            participant.points = stepPoints + expectedWeightLossPoints;
          }
        }
      }
      
      // Step goal points (once per calendar day)
      // IMPORTANT: Only calculate step points for today's data, not historical days
      // Historical days should only update FitnessHistory, not trigger point calculations
      if (steps !== undefined && isToday) {
        // Ensure steps is a number (handle string conversion)
        const stepsNum = typeof steps === 'string' ? parseInt(steps, 10) : Number(steps);
        const stepGoalValue = challenge.stepGoal || 10000;
        const stepGoalNum = typeof stepGoalValue === 'string' ? parseInt(stepGoalValue, 10) : Number(stepGoalValue);
        
        const now = new Date();
        const lastStepPointDate = participant.lastStepDate ? new Date(participant.lastStepDate) : null;
        const canEarnPoint = isNewCalendarDay(lastStepPointDate);
        const todayKey = getDayKey(new Date());
        const lastKey = lastStepPointDate ? getDayKey(new Date(lastStepPointDate)) : null;
        const stepGoalPointsBefore = participant.stepGoalPoints || 0;
        
        console.log(`🔍 Step goal check for ${redactEmail(email)}:`, {
          steps: stepsNum,
          stepGoal: stepGoalNum,
          reachedGoal: stepsNum >= stepGoalNum,
          lastStepPointTime: lastStepPointDate?.toISOString(),
          canEarnPoint,
          hoursSinceLastPoint: lastStepPointDate ? ((now.getTime() - lastStepPointDate.getTime()) / (1000 * 60 * 60)).toFixed(2) : 'N/A',
          currentStepPoints: participant.stepGoalPoints || 0
        });
        
        // Update step count regardless of goal achievement
        participant.lastStepCount = stepsNum;
        
        // Award point immediately when goal is reached (if a new calendar day)
        // IMPORTANT: Must meet or exceed the goal (steps >= challenge.stepGoal)
        if (canEarnPoint && stepsNum >= stepGoalNum) {
          // Initialize fields if needed
          if (!participant.stepGoalPoints) participant.stepGoalPoints = 0;
          if (!participant.stepGoalDaysAchieved) participant.stepGoalDaysAchieved = 0;
          
          // Award the point
          participant.stepGoalPoints += 1;
          participant.stepGoalDaysAchieved += 1;
          participant.lastStepPointTimestamp = now;
          participant.lastStepDate = new Date(now);
          
          // Update total points: step points + weight loss points (always included)
          const stepPoints = participant.stepGoalPoints;
          const weightLossPoints = participant.weightLossPoints || 0;
          participant.points = stepPoints + weightLossPoints;
          
          pointsEarned += 1;
          console.log(`🏆 Step goal achieved! +1 point (${stepsNum.toLocaleString()} steps >= ${stepGoalNum.toLocaleString()} goal)`);
          console.log(`📊 Updated: ${participant.stepGoalPoints} step points, ${participant.stepGoalDaysAchieved} days achieved`);
          console.log(`📊 Total points: ${participant.points} (${stepPoints} step + ${weightLossPoints} weight loss)`);
        } else if (!canEarnPoint && stepsNum >= stepGoalNum) {
          console.log(`✅ Step goal met but point already awarded today`);
          // Still update total points to ensure consistency
          const stepPoints = participant.stepGoalPoints || 0;
          const weightLossPoints = participant.weightLossPoints || 0;
          participant.points = stepPoints + weightLossPoints;
        } else if (stepsNum < stepGoalNum) {
          const remaining = stepGoalNum - stepsNum;
          console.log(`📊 Step progress: ${stepsNum.toLocaleString()}/${stepGoalNum.toLocaleString()} (${remaining.toLocaleString()} remaining) - Goal NOT met, no point awarded`);
          // Ensure points are correct even when goal not met
          const stepPoints = participant.stepGoalPoints || 0;
          const weightLossPoints = participant.weightLossPoints || 0;
          participant.points = stepPoints + weightLossPoints;
        }
      }
      
      // Save participant data with updated points
      await participant.save();
      pointsUpdates.push({ challengeId, points: participant.points, pointsEarned });
    }
    
    console.log(`📊 Points updates for ${redactEmail(email)}:`, pointsUpdates);
    
    // Broadcast update via SSE - only for today's data to prevent historical values from overwriting current state
    if (isToday) {
      broadcastUserUpdate(googleId, {
        steps: user.steps,
        weight: user.weight,
        lastSync: user.lastSync
      });
    } else {
      console.log(`📅 Skipping SSE broadcast for historical data on ${dateStr} - preserving current user state`);
    }
    
    res.json({ user, pointsUpdates });
  } catch (err) {
    if (err.code === 'source_deleted') return refuseDeleted(res);
    console.error('Points logic error:', err);
    res.status(500).json({ error: 'Failed to upsert user data or calculate points', details: err.message });
  }
}));

// GET /api/user/userdata?googleId=... - get stored user data, optionally sync from Google Fit or Fitbit
router.get('/userdata', (req, res) => storing(async (startStoring) => {
  console.log(`📥 GET /api/user/userdata - googleId: ${req.query.googleId}`);
  const { googleId } = req.query;
  if (!googleId) return res.status(400).json({ error: 'Missing googleId' });
  let user = null; // Declare outside try block so it's available in catch
  try {
    user = await User.findOne({ googleId });
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    
    // Determine data source (default to google-fit for backward compatibility)
    const dataSource = user.dataSource || 'google-fit';

    // New-style sources (Google Health) go through the HealthSource layer.
    const health = require('../services/health');
    if (health.getHealthSource(user)) {
      const recent = user.lastSync && (Date.now() - new Date(user.lastSync).getTime()) < 2 * 60 * 1000;
      if (!recent) {
        try {
          await health.syncHealthHistory(user);
        } catch (err) {
          console.error(`❌ ${dataSource} sync failed for user ${user.googleId}: ${err.message}`);
          user = (await User.findOne({ googleId })) || user; // its data may have been deleted meanwhile
        }
      }
      return res.json({
        steps: user.steps || 0,
        weight: user.weight || null,
        lastSync: user.lastSync || null,
        name: user.name || null,
        picture: user.picture || null,
        dataSource,
        needsReconnect: health.needsReconnect(user),
      });
    }
    // A server-synced source that is switched off or disconnected: return what we
    // have rather than falling through to the Google Fit code below.
    if (health.isServerSource(user)) {
      return res.json({
        steps: user.steps || 0,
        weight: user.weight || null,
        lastSync: user.lastSync || null,
        name: user.name || null,
        picture: user.picture || null,
        dataSource,
        needsReconnect: health.needsReconnect(user),
      });
    }
    
    // If using Fitbit, check for Fitbit tokens
    if (dataSource === 'fitbit') {
      if (!user.fitbitAccessToken) {
        console.log(`📊 Returning stored data for ${redactEmail(user.email)} (no Fitbit access token available)`);
        return res.json({ 
          steps: user.steps || 0, 
          weight: user.weight || null, 
          lastSync: user.lastSync || null,
          name: user.name || null,
          picture: user.picture || null,
          dataSource: dataSource
        });
      }
      
      // Fetch data from Fitbit
      try {
        // Check if we synced recently (within last 2 minutes) to avoid rate limits
        const now = new Date();
        const lastSyncTime = user.lastSync ? new Date(user.lastSync) : null;
        const timeSinceLastSync = lastSyncTime ? (now - lastSyncTime) : Infinity;
        const recentSyncThreshold = 2 * 60 * 1000; // 2 minutes
        
        // If we synced recently and have valid data, return stored data to avoid rate limits
        if (timeSinceLastSync < recentSyncThreshold && user.steps !== null && user.steps !== undefined) {
          console.log(`📊 Returning recent Fitbit data (synced ${Math.round(timeSinceLastSync / 1000)}s ago) to avoid rate limits`);
          const cachedResponse = { 
            steps: user.steps || 0, 
            weight: user.weight || null, 
            lastSync: user.lastSync || null,
            name: user.name || null,
            picture: user.picture || null,
            dataSource: dataSource
          };
          return res.json(cachedResponse);
        }
        
        const start = new Date(now);
        start.setDate(start.getDate() - 7); // Query last 7 days for weight
        start.setHours(0, 0, 0, 0);
        
        const fitbitData = await fetchFitbitData(user, start, now);
        console.log(`📊 [DEBUG] Fitbit userdata fitbitData.weight=${fitbitData?.weight} (type: ${typeof fitbitData?.weight})`);
        const previousSteps = user.steps;
        const previousWeight = user.weight;
        await storing(async (startStoring) => {
          await startStoring(googleId, 'fitbit');
          // A weight typed today wins over Fitbit's
          const today = FitnessHistory.normalizeDate(new Date());
          const storedToday = await FitnessHistory.findOne({ userId: googleId, date: today }).lean();
          if (hasTypedWeight(storedToday)) fitbitData.weight = storedToday.weight;
          // Update user with Fitbit data
          // If API call failed (rate limit, etc.), preserve stored steps instead of overwriting with 0
          // Only update steps if API call succeeded OR if we got valid data (> 0)
          // If API failed and returned 0, preserve existing stored steps
          if (fitbitData.stepsFetchFailed && fitbitData.steps === 0 && user.steps > 0) {
            // API call failed, preserve stored steps
            console.log(`⚠️ Fitbit API failed, preserving stored steps: ${user.steps}`);
          } else {
            // API call succeeded or returned valid data, use it
            user.steps = fitbitData.steps || 0;
          }
          if (fitbitData.weight !== null && fitbitData.weight !== undefined) {
            user.weight = fitbitData.weight;
          }
          user.lastSync = new Date();
          await user.save();
        
          // Store today's data in history
          await FitnessHistory.findOneAndUpdate(
            { userId: googleId, date: today },
            syncedDay(storedToday, {
              steps: fitbitData.steps || 0, stepsSource: 'fitbit', weight: fitbitData.weight || null, weightSource: 'fitbit'
            }),
            { upsert: true }
          );
        }); // the next sync takes its own turn
        
        // Sync historical data - sync last 30 days to populate history properly
        // This ensures StepsHistory has data to display
        const historyStart = new Date(now);
        historyStart.setDate(historyStart.getDate() - 30); // Sync last 30 days
        historyStart.setHours(0, 0, 0, 0);
        
        try {
          await syncFitbitHistory(user, historyStart, now);
          console.log(`📊 Synced Fitbit history for ${redactEmail(user.email)} (last 30 days)`);
        } catch (historyError) {
          console.error('⚠️ Error syncing Fitbit history:', historyError);
          // Don't fail the request if history sync fails
        }
        const current = await User.findOne({ googleId });
        if (hasDeleted(current, 'fitbit')) user = current; // deleted during the history sync
        
        // Broadcast update if data changed
        const didStepsChange = user.steps !== previousSteps;
        const didWeightChange = user.weight !== previousWeight;
        if (didStepsChange || didWeightChange) {
          broadcastUserUpdate(user.googleId, {
            steps: user.steps,
            weight: user.weight,
            lastSync: user.lastSync
          });
        }
        
        const responseData = { 
          steps: user.steps, 
          weight: user.weight || null, 
          lastSync: user.lastSync,
          name: user.name || null,
          picture: user.picture || null,
          dataSource: dataSource
        };
        return res.json(responseData);
      } catch (fitbitError) {
        console.error('❌ Failed to fetch Fitbit data:', fitbitError.message);
        user = (await User.findOne({ googleId })) || user; // its data may have been deleted meanwhile
        
        // Check if this is a rate limit error (429)
        const isRateLimit = fitbitError.message && (
          fitbitError.message.includes('429') || 
          fitbitError.message.includes('RESOURCE_EXHAUSTED') ||
          fitbitError.message.includes('rate limit')
        );
        
        // If rate limited and we have recent data, return it
        if (isRateLimit) {
          const lastSyncTime = user.lastSync ? new Date(user.lastSync) : null;
          const timeSinceLastSync = lastSyncTime ? (Date.now() - lastSyncTime.getTime()) : Infinity;
          const recentDataThreshold = 10 * 60 * 1000; // 10 minutes
          
          if (timeSinceLastSync < recentDataThreshold && user.steps !== null && user.steps !== undefined) {
            console.log(`⚠️ Fitbit rate limited, returning recent stored data (synced ${Math.round(timeSinceLastSync / 1000)}s ago)`);
            return res.json({ 
              steps: user.steps || 0, 
              weight: user.weight || null, 
              lastSync: user.lastSync || null,
              name: user.name || null,
              picture: user.picture || null,
              dataSource: dataSource,
              warning: 'Fitbit rate limited, using recent stored data'
            });
          } else {
            console.log(`⚠️ Fitbit rate limited and stored data is old (${Math.round(timeSinceLastSync / 1000)}s ago), returning it anyway`);
          }
        }
        
        // Return stored data on error (but don't overwrite if frontend has newer data)
        return res.json({ 
          steps: user.steps || 0, 
          weight: user.weight || null, 
          lastSync: user.lastSync || null,
          name: user.name || null,
          picture: user.picture || null,
          dataSource: dataSource,
          error: isRateLimit ? 'Fitbit rate limited, returning stored data' : 'Fitbit sync failed, returning stored data'
        });
      }
    }
    
    // Default: Google Fit (existing logic)
    // If user has no access token, just return stored data
    if (!user.accessToken) {
      console.log(`📊 Returning stored data for ${redactEmail(user.email)} (no access token available)`);
      return res.json({ 
        steps: user.steps || 0, 
        weight: user.weight || null, 
        lastSync: user.lastSync || null,
        name: user.name || null,
        picture: user.picture || null,
        dataSource: dataSource
      });
    }

    // Ensure tokens are valid and refresh proactively if needed
    let oauth2Client;
    try {
      const tokenResult = await ensureValidGoogleTokens(user);
      oauth2Client = tokenResult.oauth2Client;
      if (tokenResult.refreshed) {
        console.log(`🔑 Token refreshed proactively for ${redactEmail(user.email)}`);
      }
    } catch (tokenError) {
      console.error('❌ Token validation/refresh failed:', tokenError.message);
      user = (await User.findOne({ googleId })) || user; // its data may have been deleted meanwhile
      // If token refresh fails, return stored data instead of error
      return res.json({ 
        steps: user.steps || 0, 
        weight: user.weight || null, 
        lastSync: user.lastSync || null,
        name: user.name || null,
        picture: user.picture || null,
        error: 'Token refresh failed, returning stored data'
      });
    }

    // Fetch Google Fit data - query last 7 days to get most recent weight (not just today's)
    const now = new Date();
    const start = new Date(now);
    start.setDate(start.getDate() - 7); // Query last 7 days to get most recent weight
    start.setHours(0, 0, 0, 0);
    
    // Set end to the end of today (or next midnight) to ensure the last bucket (today)
    // covers the full day range, preventing potential aggregation oddities for partial periods.
    const end = new Date(now);
    end.setHours(23, 59, 59, 999);
    
    // Get the current access token (may have been refreshed)
    const credentials = await oauth2Client.getAccessToken();
    const accessToken = credentials.token || user.accessToken;
    
    const response = await fetch('https://www.googleapis.com/fitness/v1/users/me/dataset:aggregate', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        aggregateBy: [
          { dataTypeName: 'com.google.step_count.delta' },
          { dataTypeName: 'com.google.weight' }
        ],
        bucketByTime: { durationMillis: 24 * 60 * 60 * 1000 }, // Daily buckets
        startTimeMillis: start.getTime(),
        endTimeMillis: end.getTime()
      }),
    });
    
    // Check if API call failed
    if (!response.ok) {
      const errorText = await response.text();
      console.error(`❌ Google Fit API error: ${response.status} - ${errorText}`);
      user = (await User.findOne({ googleId })) || user; // its data may have been deleted meanwhile
      // Return stored data instead of overwriting with 0
      return res.json({ 
        steps: user.steps || 0, 
        weight: user.weight || null, 
        lastSync: user.lastSync || null,
        name: user.name || null,
        picture: user.picture || null,
        dataSource: dataSource,
        error: 'Google Fit API failed, returning stored data'
      });
    }
    
    const data = await response.json();

    await startStoring(googleId, 'google-fit');

    // Store historical data for each day in the response
    let todaySteps = 0;
    let todayWeight = null;
    if (data.bucket && data.bucket.length > 0) {
      for (const bucket of data.bucket) {
        // Google Fit API can return timestamps in different formats:
        // - startTimeMillisNanos: nanoseconds (need to divide by 1,000,000)
        // - startTimeMillis: milliseconds (use directly)
        // Sometimes startTimeMillisNanos is actually in milliseconds despite the name
        const rawNanos = bucket.startTimeMillisNanos;
        const rawMillis = bucket.startTimeMillis;
        
        let bucketStartMillis;
        if (rawMillis !== undefined && rawMillis !== null) {
          // Prefer startTimeMillis if available (already in milliseconds)
          bucketStartMillis = typeof rawMillis === 'string' ? parseInt(rawMillis, 10) : rawMillis;
        } else if (rawNanos !== undefined && rawNanos !== null) {
          // If only startTimeMillisNanos is available, check if it's actually nanoseconds or milliseconds
          const nanos = typeof rawNanos === 'string' ? parseInt(rawNanos, 10) : rawNanos;
          // If the value is very large (> year 2200 in milliseconds), assume it's nanoseconds
          // Otherwise, assume it's already in milliseconds (despite the field name)
          const year2200InMillis = 7258118400000;
          if (nanos > year2200InMillis) {
            bucketStartMillis = nanos / 1000000; // Convert nanoseconds to milliseconds
          } else {
            bucketStartMillis = nanos; // Already in milliseconds
          }
        } else {
          console.warn(`⚠️ Bucket missing timestamp fields, skipping:`, { 
            hasNanos: rawNanos !== undefined, 
            hasMillis: rawMillis !== undefined,
            bucketKeys: Object.keys(bucket)
          });
          continue;
        }
        
        // Validate timestamp before creating Date
        if (bucketStartMillis === null || bucketStartMillis === undefined || isNaN(bucketStartMillis) || bucketStartMillis <= 0) {
          console.warn(`⚠️ Invalid bucket timestamp, skipping: ${bucketStartMillis}`, { 
            rawNanos, 
            rawMillis, 
            calculated: bucketStartMillis 
          });
          continue;
        }
        
        // Additional validation: check if timestamp is reasonable (between 1970 and 2100)
        const minTimestamp = 0; // Jan 1, 1970
        const maxTimestamp = 4102444800000; // Jan 1, 2100
        if (bucketStartMillis < minTimestamp || bucketStartMillis > maxTimestamp) {
          console.warn(`⚠️ Timestamp out of reasonable range: ${bucketStartMillis}, skipping bucket`);
          continue;
        }
        
        const bucketDateObj = new Date(bucketStartMillis);
        // Validate Date object is valid
        if (isNaN(bucketDateObj.getTime())) {
          console.warn(`⚠️ Invalid Date created from timestamp ${bucketStartMillis}, skipping bucket`, {
            rawNanos,
            rawMillis,
            calculated: bucketStartMillis
          });
          continue;
        }
        
        const bucketDate = FitnessHistory.normalizeDate(bucketDateObj);
        
        const stepsData = bucket.dataset?.find(d => d.dataTypeName === 'com.google.step_count.delta');
        const weightData = bucket.dataset?.find(d => d.dataTypeName === 'com.google.weight' || (d.dataSourceId && String(d.dataSourceId).includes('weight')));
        
        const steps = stepsData?.point?.[0]?.value?.[0]?.intVal ?? 0;
        // Use LAST point and LAST value (most recent weight of the day), same as index.js sync-google-fit
        const weightPoint = weightData?.point?.length ? weightData.point[weightData.point.length - 1] : null;
        const weightVal = weightPoint?.value?.length ? weightPoint.value[weightPoint.value.length - 1] : null;
        const weightKg = weightVal?.fpVal ?? null;
        const weight = weightKg ? kgToLbs(weightKg) : null; // Convert kg to lbs (same as Fitbit)
        
        // Track today's data
        const today = FitnessHistory.normalizeDate(new Date());
        if (bucketDate.getTime() === today.getTime()) {
          todaySteps = steps;
          todayWeight = weight;
        }
        
        // Store each day's data in history (only if we have data for that day)
        if (steps > 0 || weight !== null) {
          // Check for existing entry first to implement High Water Mark for steps
          const existingEntry = await FitnessHistory.findOne({ userId: googleId, date: bucketDate });
          
          let shouldUpdate = true;
          let stepsToSave = steps || 0;
          
          // If we have an existing entry and this is a historical date (not today),
          // only update steps if the new value is higher.
          // This prevents "flapping" if Google Fit returns slightly different aggregated values
          // depending on the query window (7 days vs 30 days).
          const today = FitnessHistory.normalizeDate(new Date());
          const isHistorical = bucketDate.getTime() < today.getTime();

          if (existingEntry && isHistorical) {
            // Preserve higher step count
            if (existingEntry.steps > stepsToSave) {
              stepsToSave = existingEntry.steps;
              // If steps are lower and weight is null (or same), we might not need to update at all
              if (weight === null || weight === existingEntry.weight) {
                shouldUpdate = false;
              }
            }
          }
          
          if (shouldUpdate) {
            await FitnessHistory.findOneAndUpdate(
              { userId: googleId, date: bucketDate },
              syncedDay(existingEntry, {
                // Steps and weight kept from before keep their origin
                steps: existingEntry && stepsToSave === existingEntry.steps && stepsToSave !== steps ? undefined : stepsToSave,
                stepsSource: 'google-fit',
                weight: weight || undefined,
                weightSource: 'google-fit'
              }),
              { upsert: true }
            );
          }
        }
      }
      console.log(`📊 Stored ${data.bucket.length} days of fitness history for ${redactEmail(user.email)}`);
    }
    
    // Get today's steps for user model update
    const todayStart = new Date(now);
    todayStart.setHours(0, 0, 0, 0);
    const todayBucket = data.bucket?.find(b => {
      const bucketStartMillis = b.startTimeMillisNanos ? 
        parseInt(b.startTimeMillisNanos) / 1000000 : 
        b.startTimeMillis;
      // Validate timestamp before comparing
      if (!bucketStartMillis || isNaN(bucketStartMillis) || bucketStartMillis <= 0) {
        return false;
      }
      return bucketStartMillis >= todayStart.getTime();
    });
    const stepsData = todayBucket?.dataset?.find(d => d.dataTypeName === 'com.google.step_count.delta');
    // If no data found, use null (not 0) to indicate API returned no data vs actual 0 steps
    const stepsFromGoogleFit = stepsData?.point?.[0]?.value?.[0]?.intVal ?? (data.bucket && data.bucket.length > 0 ? 0 : null);
    
    // Get the MOST RECENT weight by date (use same bucket timestamp parsing as the loop above)
    let weight = null;
    let weightBucketDate = null;
    if (data.bucket && data.bucket.length > 0) {
      let latestDateWithWeight = null;
      let weightFromLatest = null;
      let weightKgFromLatest = null;
      let numPointsFromLatest = 0;
      for (let i = 0; i < data.bucket.length; i++) {
        const bucket = data.bucket[i];
        const rawNanos = bucket.startTimeMillisNanos;
        const rawMillis = bucket.startTimeMillis;
        let bucketStartMillis;
        if (rawMillis !== undefined && rawMillis !== null) {
          bucketStartMillis = typeof rawMillis === 'string' ? parseInt(rawMillis, 10) : rawMillis;
        } else if (rawNanos !== undefined && rawNanos !== null) {
          const nanos = typeof rawNanos === 'string' ? parseInt(rawNanos, 10) : rawNanos;
          const year2200InMillis = 7258118400000;
          bucketStartMillis = nanos > year2200InMillis ? nanos / 1000000 : nanos;
        } else {
          continue;
        }
        if (bucketStartMillis == null || isNaN(bucketStartMillis) || bucketStartMillis <= 0) continue;
        const bucketDateObj = new Date(bucketStartMillis);
        if (isNaN(bucketDateObj.getTime())) continue;
        const weightData = bucket.dataset?.find(d => d.dataTypeName === 'com.google.weight' || (d.dataSourceId && String(d.dataSourceId).includes('weight')));
        if (!weightData?.point?.length) continue;
        const latestWeightPoint = weightData.point[weightData.point.length - 1];
        const weightValue = latestWeightPoint?.value?.length ? latestWeightPoint.value[latestWeightPoint.value.length - 1] : null;
        const weightKg = weightValue?.fpVal;
        if (weightKg == null || weightKg <= 0) continue;
        const bucketDateNorm = FitnessHistory.normalizeDate(bucketDateObj);
        if (latestDateWithWeight == null || bucketDateNorm.getTime() > latestDateWithWeight.getTime()) {
          latestDateWithWeight = bucketDateNorm;
          weightFromLatest = kgToLbs(weightKg);
          weightKgFromLatest = weightKg;
          numPointsFromLatest = weightData.point.length;
        }
      }
      if (latestDateWithWeight != null && weightFromLatest != null) {
        weight = weightFromLatest;
        weightBucketDate = latestDateWithWeight.toISOString().split('T')[0];
      }
    }

    // After midnight reset, steps are set to 0 for all users
    // When syncing, use Google Fit data if:
    // 1. Google Fit returns a value > 0 (always use actual step data)
    // 2. Google Fit returns 0 AND user's current steps are also 0 (new day after midnight reset)
    // Otherwise, preserve existing steps if Google Fit returns 0 (prevents overwriting valid steps with 0)
    // Only preserve existing steps if Google Fit returns no data (null/undefined)
    // This prevents the bouncing effect where GET endpoint overwrites correct steps with 0
    const steps = stepsFromGoogleFit !== null && stepsFromGoogleFit !== undefined 
      ? (stepsFromGoogleFit > 0 || user.steps === 0 ? stepsFromGoogleFit : user.steps)
      : (user.steps || 0);

    // A weight typed today wins over Google Fit's
    const today = FitnessHistory.normalizeDate(new Date());
    const storedToday = await FitnessHistory.findOne({ userId: googleId, date: today }).lean();
    if (hasTypedWeight(storedToday)) weight = storedToday.weight;

    // Preserve previous values so we can decide whether to broadcast later
    const previousSteps = user.steps;
    const previousWeight = user.weight;

    // Update user in DB
    user.steps = steps;
    // Only update user's weight if Google Fit returned a valid weight (non-null)
    if (weight !== null && weight !== undefined) {
      user.weight = weight;
    }
    user.lastSync = new Date();
    await user.save();

    // Store historical data for today - use stepsFromGoogleFit (not the preserved user.steps)
    // This ensures history reflects what Google Fit actually returned, even if it's 0
    await FitnessHistory.findOneAndUpdate(
      { userId: googleId, date: today },
      syncedDay(storedToday, {
        steps: stepsFromGoogleFit || 0,
        stepsSource: 'google-fit',
        // `weight` is already converted to lbs above when extracted from buckets,
        // so don't convert again — just store the value if present
        weight: (weight !== null && weight !== undefined) ? weight : null,
        weightSource: 'google-fit'
      }),
      { upsert: true }
    );
    console.log(`📊 Stored Google Fit history for ${redactEmail(user.email)} on ${today.toISOString()}: steps=${stepsFromGoogleFit}, weight=${(weight !== null && weight !== undefined) ? weight : null} (user.steps preserved as ${steps})`);

    // Broadcast update via SSE only if something actually changed to avoid UI bouncing
    const didStepsChange = user.steps !== previousSteps;
    const didWeightChange = user.weight !== previousWeight;
    if (didStepsChange || didWeightChange) {
      broadcastUserUpdate(user.googleId, {
        steps: user.steps,
        weight: user.weight,
        lastSync: user.lastSync
      });
    } else {
      // Still log that we skipped broadcast because nothing changed
      console.log(`📡 No user state change for ${redactEmail(user.email)}; skipping SSE broadcast`);
    }
    // Return values: prefer Google Fit value when present, otherwise return stored DB value
    const weightToReturn = (weight !== null && weight !== undefined) ? weight : (user.weight || null);
    // Use the calculated 'steps' value which already has the preservation logic applied
    const stepsToReturn = steps;
    const responseData = { 
      steps: stepsToReturn, 
      weight: weightToReturn, 
      lastSync: user.lastSync,
      name: user.name || null,
      picture: user.picture || null,
      dataSource: dataSource
    };
    res.json(responseData);
  } catch (err) {
    console.error('Failed to fetch Google Fit data:', err.message);
    // If Google Fit fetch fails, return stored data instead of error
    // This ensures the frontend always gets data even if sync fails
    // Fetch user again: its data may have been deleted meanwhile
    let userForError = user;
    if (googleId) {
      try {
        userForError = (await User.findOne({ googleId })) || user;
      } catch (dbErr) {
        console.error('Failed to fetch user in error handler:', dbErr.message);
      }
    }
    if (userForError) {
      console.log(`📊 Returning stored data due to Google Fit sync error for ${redactEmail(userForError.email)}`);
      res.json({ 
        steps: userForError.steps || 0, 
        weight: userForError.weight || null, 
        lastSync: userForError.lastSync || null,
        name: userForError.name || null,
        picture: userForError.picture || null,
        dataSource: userForError.dataSource || 'google-fit'
      });
    } else {
      console.error('User not found, cannot return stored data');
      res.status(500).json({ error: 'Failed to fetch user data', details: err.message });
    }
  }
}));

// PUT /api/user/profile - update user profile (name and picture)
router.put('/profile', async (req, res) => {
  const { googleId, name, picture } = req.body;
  
  if (!googleId) {
    return res.status(400).json({ error: 'Missing googleId' });
  }
  
  if (!name && !picture) {
    return res.status(400).json({ error: 'At least one field (name or picture) must be provided' });
  }

  try {
    const updateData = {};
    if (name !== undefined) updateData.name = name;
    if (picture !== undefined) updateData.picture = picture;

    const user = await User.findOneAndUpdate(
      { googleId },
      { $set: updateData },
      { new: true }
    );

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    console.log(`✅ Updated profile for user ${googleId}:`, updateData);
    
    res.json({ 
      message: 'Profile updated successfully',
      user: {
        googleId: user.googleId,
        name: user.name,
        email: user.email,
        picture: user.picture
      }
    });
  } catch (err) {
    console.error('❌ Failed to update user profile:', err);
    res.status(500).json({ error: 'Failed to update profile', details: err.message });
  }
});

// PUT /api/user/datasource - update user's data source preference
router.put('/datasource', async (req, res) => {
  const { googleId, dataSource } = req.body;
  
  if (!googleId) {
    return res.status(400).json({ error: 'Missing googleId' });
  }
  if (googleId !== req.user.googleId) {
    return res.status(403).json({ error: 'You can only change your own data source' });
  }
  
  if (['google-fit', 'fitbit'].includes(dataSource)) {
    return res.status(400).json({ error: `${dataSource === 'fitbit' ? 'Fitbit' : 'Google Fit'} is no longer available. Connect Google Health or WHOOP.` });
  }
  if (!dataSource || !['google-health', 'whoop', 'oura'].includes(dataSource)) {
    return res.status(400).json({ error: 'Invalid dataSource. Must be "google-health", "whoop" or "oura"' });
  }
  if (dataSource === 'oura' && !require('../config/healthSources').isOuraEnabled()) {
    return res.status(404).json({ error: 'Oura is not enabled' });
  }
  
  try {
    const user = await User.findOne({ googleId });
    
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    
    // If switching to Fitbit, check if user has Fitbit tokens
    if (dataSource === 'fitbit' && !user.fitbitAccessToken) {
      return res.status(400).json({ 
        error: 'Fitbit not connected. Please connect your Fitbit account first.',
        requiresAuth: true
      });
    }
    
    if (dataSource === 'whoop' && !user.whoopRefreshToken) {
      return res.status(400).json({
        error: 'WHOOP not connected. Connect it first.',
        requiresAuth: true
      });
    }

    if (dataSource === 'oura' && !user.ouraRefreshToken) {
      return res.status(400).json({
        error: 'Oura not connected. Connect it first.',
        requiresAuth: true
      });
    }

    if (dataSource === 'google-health' && !user.googleHealthRefreshToken) {
      return res.status(400).json({
        error: 'Google Health not connected. Connect it first.',
        requiresAuth: true
      });
    }

    // Points v2 source lock
    const sourceLock = require('../services/health/sourceLock');
    const lock = await sourceLock.checkSwitch(user.googleId, dataSource);
    if (!lock.ok) {
      return res.status(409).json({ error: lock.message, locked: true, locks: lock.locks });
    }

    // Update data source
    user.dataSource = dataSource;
    if (dataSource === 'google-health') user.oauthType = 'google';
    await user.save();
    if (lock.upgrade) await sourceLock.moveLocks(user.googleId, dataSource);
    
    console.log(`✅ Updated data source for user ${googleId} to ${dataSource}`);
    
    res.json({ 
      message: 'Data source updated successfully',
      dataSource: user.dataSource
    });
  } catch (err) {
    console.error('❌ Failed to update data source:', err);
    res.status(500).json({ error: 'Failed to update data source', details: err.message });
  }
});

// PUT /api/user/max-heart-rate { maxHeartRate } - the signed-in user's max HR,
// used for Effort Points when a workout has no heart-rate zone breakdown.
// null clears it (back to the default).
router.put('/max-heart-rate', async (req, res) => {
  const SCORING_V2 = require('../config/scoringV2');
  const raw = req.body?.maxHeartRate;
  const value = raw === null || raw === '' ? null : Number(raw);
  if (value !== null && !(Number.isInteger(value) && value >= SCORING_V2.MIN_MAX_HR && value <= SCORING_V2.MAX_MAX_HR)) {
    return res.status(400).json({ error: `Max heart rate must be a whole number from ${SCORING_V2.MIN_MAX_HR} to ${SCORING_V2.MAX_MAX_HR}` });
  }
  try {
    const user = await User.findOne({ googleId: req.user.googleId });
    if (!user) return res.status(404).json({ error: 'User not found' });
    user.maxHeartRate = value === null ? undefined : value;
    await user.save();
    res.json({ maxHeartRate: user.maxHeartRate || null, defaultMaxHeartRate: SCORING_V2.DEFAULT_MAX_HR });
  } catch (err) {
    console.error('❌ Failed to update max heart rate:', err.message);
    res.status(500).json({ error: 'Failed to update max heart rate' });
  }
});

// GET /api/user/datasource?googleId=... - get user's data source preference and connection status
router.get('/datasource', async (req, res) => {
  const { googleId } = req.query;
  
  if (!googleId) {
    return res.status(400).json({ error: 'Missing googleId' });
  }
  
  try {
    const user = await User.findOne({ googleId });
    
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    
    const health = require('../services/health');
    const { isGoogleHealthEnabled, isWhoopEnabled, isOuraEnabled } = require('../config/healthSources');
    res.json({
      dataSource: user.dataSource || 'google-fit',
      googleFitConnected: !!user.accessToken,
      googleFitDeleted: hasDeleted(user, 'google-fit'), // nothing syncs from it any more
      fitbitConnected: !!user.fitbitAccessToken,
      googleHealthEnabled: isGoogleHealthEnabled(),
      googleHealthConnected: !!user.googleHealthRefreshToken,
      googleHealthConnectedAt: user.googleHealthConnectedAt || null,
      whoopEnabled: isWhoopEnabled(),
      whoopConnected: !!user.whoopRefreshToken,
      whoopConnectedAt: user.whoopConnectedAt || null,
      ouraEnabled: isOuraEnabled(),
      ouraConnected: !!user.ouraRefreshToken,
      ouraConnectedAt: user.ouraConnectedAt || null,
      ouraConsentAt: user.ouraConsentAt || null,
      ouraMembershipLapsed: user.ouraLastError === 'membership',
      // Sources with a "Delete my data" button
      sourcesWithData: await require('../services/health/deleteSourceData').sourcesWithData(user),
      sourceLocks: await require('../services/health/sourceLock').getActiveLocks(user.googleId),
      oauthType: user.oauthType || null,
      needsReconnect: health.needsReconnect(user),
      shouldSwitchSource: health.shouldSwitchSource(user),
      maxHeartRate: user.maxHeartRate || null,
      defaultMaxHeartRate: require('../config/scoringV2').DEFAULT_MAX_HR
    });
  } catch (err) {
    console.error('❌ Failed to get data source status:', err);
    res.status(500).json({ error: 'Failed to get data source status', details: err.message });
  }
});

// GET /api/user/latest-weight/:googleId - the user's most recent weigh-in, however old
router.get('/latest-weight/:googleId', async (req, res) => {
  const { googleId } = req.params;
  if (!req.user.isBot && googleId !== req.user.googleId) {
    return res.status(403).json({ error: 'Not allowed for this user' });
  }
  try {
    const { latestStoredWeight } = require('../services/health');
    const latest = await latestStoredWeight(googleId);
    if (latest) return res.json(latest);
    const user = await User.findOne({ googleId }).select('weight').lean();
    return res.json({ weight: user?.weight ?? null, date: null, source: null });
  } catch (err) {
    console.error('Failed to get latest weight:', err.message);
    return res.status(500).json({ error: 'Failed to get latest weight' });
  }
});

// GET /api/user/fitness-history/:googleId - get fitness history for a user
router.get('/fitness-history/:googleId', async (req, res) => {
  const { googleId } = req.params;
  const { startDate, endDate, limit } = req.query;
  
  if (!googleId) {
    return res.status(400).json({ error: 'Missing googleId parameter' });
  }
  
  try {
    const query = { userId: googleId };
    
    // Add date range if provided
    let normalizedStartDate = null;
    let normalizedEndDate = null;
    if (startDate || endDate) {
      query.date = {};
      if (startDate) {
        normalizedStartDate = FitnessHistory.normalizeDate(new Date(startDate));
        query.date.$gte = normalizedStartDate;
      }
      if (endDate) {
        normalizedEndDate = FitnessHistory.normalizeDate(new Date(endDate));
        normalizedEndDate.setHours(23, 59, 59, 999); // End of day
        query.date.$lte = normalizedEndDate;
      }
    }
    
    const limitNum = limit ? parseInt(limit, 10) : 30; // Default to last 30 days
    
    
    // Fetch all entries (including duplicates for the same date)
    const allEntries = await FitnessHistory.find(query)
      .sort({ date: -1, updatedAt: -1 })
      .limit(limitNum * 2); // Get more entries to handle duplicates
    
    // Group entries by date and prioritize manual entries
    const entriesByDate = new Map();
    allEntries.forEach(entry => {
      const dateKey = entry.date?.toISOString();
      if (!dateKey) return;
      
      if (!entriesByDate.has(dateKey)) {
        entriesByDate.set(dateKey, []);
      }
      entriesByDate.get(dateKey).push(entry);
    });
    
    // For each date, prioritize manual entries with weight, then any entry with weight
    const history = [];
    entriesByDate.forEach((entries, dateKey) => {
      // Sort entries: manual with weight first, then any with weight, then by updatedAt
      entries.sort((a, b) => {
        const aIsManual = hasTypedWeight(a);
        const bIsManual = hasTypedWeight(b);
        if (aIsManual && !bIsManual) return -1;
        if (!aIsManual && bIsManual) return 1;
        
        const aHasWeight = a.weight !== null && a.weight !== undefined;
        const bHasWeight = b.weight !== null && b.weight !== undefined;
        if (aHasWeight && !bHasWeight) return -1;
        if (!aHasWeight && bHasWeight) return 1;
        
        return new Date(b.updatedAt) - new Date(a.updatedAt);
      });
      
      // Use the best entry (first after sorting)
      history.push(entries[0]);
    });
    
    // Also check for manual entries that might not match the date query exactly
    // This is a safety net to ensure manual entries are included
    // Check for manual entries created/updated in the last 48 hours (in case date normalization differs or sync timing)
    const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const recentManualEntries = await FitnessHistory.find({
      userId: googleId,
      $and: [
        TYPED_WEIGHT,
        { $or: [
          { createdAt: { $gte: twoDaysAgo } },
          { updatedAt: { $gte: twoDaysAgo } }
        ] }
      ]
    }).sort({ updatedAt: -1 }); // Get most recent first
    
    
    // CRITICAL: Always include recent manual entries, even if they're outside the date range
    // Manual entries take precedence and should always be shown if they were created/updated recently
    // This ensures that manually entered weights appear immediately, even if the query date range doesn't include them yet
    const manualEntriesToInclude = recentManualEntries.filter(e => {
      const entryDateKey = e.date?.toISOString();
      if (!entryDateKey) return false;
      
      // Always include recent manual entries with weight, regardless of date range
      // This ensures manual entries are always visible
      return e.weight !== null && e.weight !== undefined;
    });
    
    
    // Merge recent manual entries with query results - they will be prioritized in the grouping step
    // Add them to allEntries so they get included in the grouping
    allEntries.push(...manualEntriesToInclude);
    
    // Re-group after adding manual entries
    entriesByDate.clear();
    allEntries.forEach(entry => {
      const dateKey = entry.date?.toISOString();
      if (!dateKey) return;
      
      if (!entriesByDate.has(dateKey)) {
        entriesByDate.set(dateKey, []);
      }
      entriesByDate.get(dateKey).push(entry);
    });
    
    // Re-process history with manual entries included
    history.length = 0; // Clear existing history
    entriesByDate.forEach((entries, dateKey) => {
      // Sort entries: manual with weight first, then any with weight, then by updatedAt
      entries.sort((a, b) => {
        const aIsManual = hasTypedWeight(a);
        const bIsManual = hasTypedWeight(b);
        if (aIsManual && !bIsManual) return -1;
        if (!aIsManual && bIsManual) return 1;
        
        const aHasWeight = a.weight !== null && a.weight !== undefined;
        const bHasWeight = b.weight !== null && b.weight !== undefined;
        if (aHasWeight && !bHasWeight) return -1;
        if (!aHasWeight && bHasWeight) return 1;
        
        return new Date(b.updatedAt) - new Date(a.updatedAt);
      });
      
      // Use the best entry (first after sorting)
      history.push(entries[0]);
    });
    
    // Sort by date descending and limit
    history.sort((a, b) => new Date(b.date) - new Date(a.date));
    const limitedHistory = history.slice(0, limitNum);
    
    
    res.json(limitedHistory);
  } catch (err) {
    console.error('Error fetching fitness history:', err);
    res.status(500).json({ error: 'Failed to fetch fitness history', details: err.message });
  }
});

module.exports = router;

