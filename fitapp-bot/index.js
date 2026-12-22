// Logs must never contain a user's email.
const redactEmail = (e) => (e && typeof e === 'string' && e.indexOf('@') > 0 ? `${e[0]}***${e.slice(e.indexOf('@'))}` : '[redacted]');
const sdk = require('matrix-js-sdk');
const mongoose = require('mongoose');
const cron = require('node-cron');
const crypto = require('crypto');
let fetch;
try {
  fetch = global.fetch ? global.fetch.bind(global) : require('node-fetch');
} catch (err) {
  console.error('❌ Failed to initialize fetch:', err.message);
  throw err;
}
require('dotenv').config();

// Import models
const Challenge = require('./models/Challenge');
const ChallengeParticipant = require('./models/ChallengeParticipant');
const User = require('./models/User');
const ChatMessage = require('./models/ChatMessage');
const FitnessHistory = require('./models/FitnessHistory');
const announcements = require('./announcements');
const { createDelivery } = require('./delivery');
const { addDays, dayOf, dayBounds, isActiveOn, hasEndedBy } = require('./challengeDays');

// MongoDB connection
let mongoConnected = false;
const connectMongo = async () => {
  try {
    await mongoose.connect(process.env.MONGO_URI || 'mongodb://mongoosedb:27017/fitapp');
    mongoConnected = true;
    console.log('✅ Connected to MongoDB');
  } catch (err) {
    console.error('❌ MongoDB connection failed:', err.message);
    throw err;
  }
};

// Matrix client setup
let matrixClient = null;
let matrixConnected = false;
const MAX_RETRIES = 10;
const INITIAL_RETRY_DELAY = 1000; // 1 second
// A Matrix request that gets no answer (e.g. Synapse still starting) must fail so
// the retry logic runs. Without this the bot once waited on its first login for
// days and never started its scheduled checks or cards.
const MATRIX_REQUEST_TIMEOUT_MS = 30000;
const withTimeout = (promise, ms, label) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms / 1000}s`)), ms);
  promise.then(
    (value) => { clearTimeout(timer); resolve(value); },
    (err) => { clearTimeout(timer); reject(err); }
  );
});
const MAX_WAIT_TIME = 120000; // 2 minutes max wait (prevents Docker timeouts)
const MAX_RATE_LIMIT_RETRIES = 3; // Give up after 3 rate limit errors
// Application timezone (IANA name, e.g. America/New_York). Falls back to BOT_TIMEZONE/legacy default.
const APP_TIMEZONE = process.env.APP_TIMEZONE || process.env.BOT_TIMEZONE || 'America/New_York';
const BOT_TIMEZONE = APP_TIMEZONE;
const CARD_CHECK_INTERVAL_MS = 10 * 60 * 1000;
const SYNC_CONCURRENCY = Number.parseInt(process.env.SYNC_CONCURRENCY || '5', 10);
const MATRIX_REGISTRATION_SHARED_SECRET = process.env.MATRIX_REGISTRATION_SHARED_SECRET;

const today = () => dayOf(new Date(), BOT_TIMEZONE);

const runWithConcurrency = async (items, limit, handler) => {
  const safeLimit = Math.max(1, Number.isFinite(limit) ? limit : 1);
  let index = 0;
  const workers = Array.from({ length: Math.min(safeLimit, items.length) }, async () => {
    while (index < items.length) {
      const currentIndex = index;
      index += 1;
      await handler(items[currentIndex], currentIndex);
    }
  });
  await Promise.all(workers);
};

const isChangeStreamSupported = async () => {
  try {
    const admin = mongoose.connection?.db?.admin();
    if (!admin) {
      return { supported: false, reason: 'no_admin' };
    }
    const hello = await admin.command({ hello: 1 });
    const supported = Boolean(hello?.setName);
    return { supported, reason: supported ? 'replica_set' : 'standalone' };
  } catch (err) {
    return { supported: false, reason: 'error', error: err.message };
  }
};

const registerMatrixUserIfNeeded = async () => {
  const botUsername = process.env.BOT_USERNAME || 'fitness_motivator';
  const botPassword = process.env.BOT_PASSWORD;
  const matrixUrl = process.env.MATRIX_HOMESERVER_URL || 'http://synapse:8008';

  if (!MATRIX_REGISTRATION_SHARED_SECRET || !botPassword) {
    return { skipped: true };
  }

  try {
    const nonceResponse = await fetch(`${matrixUrl}/_synapse/admin/v1/register`, { method: 'GET', signal: AbortSignal.timeout(MATRIX_REQUEST_TIMEOUT_MS) });
    if (!nonceResponse.ok) {
      return { skipped: false, status: nonceResponse.status };
    }
    const nonceData = await nonceResponse.json();
    const nonce = nonceData.nonce;
    const adminFlag = false;
    const mac = crypto.createHmac('sha1', MATRIX_REGISTRATION_SHARED_SECRET)
      .update(`${nonce}\0${botUsername}\0${botPassword}\0${adminFlag ? 'admin' : 'notadmin'}`)
      .digest('hex');

    const registerResponse = await fetch(`${matrixUrl}/_synapse/admin/v1/register`, {
      signal: AbortSignal.timeout(MATRIX_REQUEST_TIMEOUT_MS),
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nonce,
        username: botUsername,
        password: botPassword,
        admin: adminFlag,
        mac
      })
    });

    return { skipped: false, status: registerResponse.status };
  } catch (err) {
    return { skipped: false, error: err.message };
  }
};

const connectMatrix = async (retryCount = 0, rateLimitCount = 0) => {
  try {
    const botUsername = process.env.BOT_USERNAME || 'fitness_motivator';
    const botPassword = process.env.BOT_PASSWORD;
    const matrixServerName = process.env.MATRIX_SERVER_NAME || 'fitapp.local';
    const matrixUrl = process.env.MATRIX_HOMESERVER_URL || 'http://synapse:8008';
    
    if (!botPassword) {
      console.error('❌ BOT_PASSWORD environment variable is not set!');
      console.error('💡 Set BOT_PASSWORD in your .env file or docker-compose.yml');
      throw new Error('BOT_PASSWORD not set');
    }

    await registerMatrixUserIfNeeded();
    
    console.log(`🔄 Attempting to connect to Matrix (attempt ${retryCount + 1}/${MAX_RETRIES})...`);
    console.log(`   Username: ${botUsername}`);
    console.log(`   Server: ${matrixUrl}`);
    console.log(`   Domain: ${matrixServerName}`);
    
    const client = sdk.createClient({
      baseUrl: matrixUrl,
      userId: `@${botUsername}:${matrixServerName}`,
      accessToken: null, // Will be set after login
    });

    const response = await withTimeout(client.login('m.login.password', {
      user: botUsername,
      password: botPassword,
    }), MATRIX_REQUEST_TIMEOUT_MS, 'Matrix login');

    client.setAccessToken(response.access_token);
    matrixClient = client;
    matrixConnected = true;
    
    console.log('✅ Connected to Matrix');
    
    // Start the client
    await client.startClient({ initialSyncLimit: 10 });
    
    return client;
  } catch (err) {
    // Try multiple ways to get status code
    const statusCode = err.httpStatus || 
                      err.statusCode || 
                      err.status || 
                      (err.data && (err.data.statusCode || err.data.status)) ||
                      (err.message && err.message.match(/\[(\d+)\]/) ? parseInt(err.message.match(/\[(\d+)\]/)[1]) : null) ||
                      0;
    
    // Handle rate limiting (429) - wait but give up after too many
    if (statusCode === 429) {
      const newRateLimitCount = rateLimitCount + 1;
      
      // Give up if we've hit rate limits too many times
      if (newRateLimitCount > MAX_RATE_LIMIT_RETRIES) {
        console.error(`❌ Matrix rate limited too many times (${newRateLimitCount}). Giving up for now.`);
        console.error('⚠️  Bot will continue running and retry Matrix connection periodically.');
        return null;
      }
      
      // Try multiple ways to get retry_after_ms
      const retryAfterMs = err.data?.retry_after_ms || 
                          err.retry_after_ms || 
                          err.data?.retry_after || 
                          (err.data?.errcode === 'M_LIMIT_EXCEEDED' && err.data?.retry_after_ms) ||
                          (INITIAL_RETRY_DELAY * Math.pow(2, retryCount + 2));
      // Cap the delay to prevent Docker timeouts
      const delay = Math.min(Math.max(retryAfterMs, 60000), MAX_WAIT_TIME);
      
      if (retryCount < MAX_RETRIES - 1) {
        console.error(`❌ Matrix rate limited (attempt ${retryCount + 1}/${MAX_RETRIES}, rate limit #${newRateLimitCount}): ${err.message}`);
        console.log(`⏳ Waiting ${Math.round(delay / 1000)} seconds before retry (rate limit, capped at ${MAX_WAIT_TIME/1000}s)...`);
        
        try {
          // Wait with periodic logging to keep process alive and visible
          const logInterval = 30000; // Log every 30 seconds
          let elapsed = 0;
          
          while (elapsed < delay) {
            const remaining = delay - elapsed;
            const waitTime = Math.min(remaining, logInterval);
            
            console.log(`⏳ Still waiting... ${Math.round(remaining / 1000)} seconds remaining`);
            
            await new Promise(resolve => setTimeout(resolve, waitTime));
            elapsed += waitTime;
          }
          
          console.log('✅ Wait complete, retrying Matrix connection...');
          return connectMatrix(retryCount + 1, newRateLimitCount);
        } catch (waitErr) {
          console.error('❌ Error during wait:', waitErr.message);
          throw waitErr;
        }
      }
    }
    
    // Handle authentication errors (403) - provide helpful message
    if (statusCode === 403) {
      const botUsername = process.env.BOT_USERNAME || 'fitness_motivator';
      const hasPassword = !!process.env.BOT_PASSWORD;
      
      console.error(`❌ Matrix authentication failed (attempt ${retryCount + 1}/${MAX_RETRIES}): Invalid username or password`);
      console.error('');
      console.error('🔍 Troubleshooting steps:');
      console.error('   1. Verify BOT_PASSWORD is set:');
      console.error(`      echo $BOT_PASSWORD  (should show a password, not empty)`);
      console.error(`      Has password: ${hasPassword ? '✅ Yes' : '❌ No'}`);
      console.error('');
      console.error('   2. Check if bot user exists in Matrix:');
      console.error(`      docker exec -it fitapp-synapse register_new_matrix_user -c /data/homeserver.yaml http://localhost:8008`);
      console.error(`      Username: ${botUsername}`);
      console.error(`      Password: [your BOT_PASSWORD value]`);
      console.error('');
      
      if (retryCount < MAX_RETRIES - 1) {
        const delay = INITIAL_RETRY_DELAY * Math.pow(2, retryCount);
        console.log(`⏳ Retrying in ${delay / 1000} seconds...`);
        await new Promise(resolve => setTimeout(resolve, delay));
        return connectMatrix(retryCount + 1, rateLimitCount);
      }
    }
    
    // Other errors
    if (retryCount < MAX_RETRIES - 1) {
      const delay = INITIAL_RETRY_DELAY * Math.pow(2, retryCount);
      console.error(`❌ Matrix connection failed (attempt ${retryCount + 1}/${MAX_RETRIES}): ${err.message}`);
      console.log(`⏳ Retrying in ${delay / 1000} seconds...`);

      await new Promise(resolve => setTimeout(resolve, delay));
      return connectMatrix(retryCount + 1, rateLimitCount);
    }
    
    // Max retries reached - don't throw, just log and return null
    console.error('❌ Failed to connect to Matrix after', MAX_RETRIES, 'attempts');
    console.error('⚠️  Bot will continue running but Matrix features will be unavailable.');
    console.error('   Fix the authentication issue and restart the bot to reconnect.');
    return null;
  }
};

// --- Announcements (announcements.js decides, delivery.js sends) ---------------

const backendBase = () => process.env.BACKEND_URL || process.env.BACKEND_API_URL || 'http://backend:3000';

const botHeaders = () => {
  const botSecret = process.env.BOT_SECRET || process.env.BOT_PASSWORD;
  return { 'Content-Type': 'application/json', ...(botSecret && { 'x-bot-secret': botSecret }) };
};

const chatFields = ({ key, challengeId, sender, message, messageType, cardData, userId, userPicture }) => ({
  announcementKey: key, challengeId, sender, message, isBot: true, messageType, cardData, userId, userPicture,
});

const deliver = createDelivery({
  postToApp: async (announcement) => {
    const res = await fetch(`${backendBase()}/api/chat/${announcement.challengeId}/messages`, {
      method: 'POST', headers: botHeaders(), body: JSON.stringify(chatFields(announcement)), signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new Error(`chat ${res.status}`);
    return !(await res.json()).duplicate;
  },
  saveToChat: async (announcement) => {
    await ChatMessage.createIndexes(); // the unique index on the key must exist first
    try {
      await ChatMessage.create(chatFields(announcement));
      return true;
    } catch (err) {
      if (err.code === 11000) return false;
      throw err;
    }
  },
  copyToMatrix: async ({ roomId, message }) => {
    if (!roomId || !matrixClient || !matrixConnected) return;
    await withTimeout(matrixClient.sendEvent(roomId, 'm.room.message', { msgtype: 'm.text', body: message }), MATRIX_REQUEST_TIMEOUT_MS, 'Matrix message');
  },
});

// The moment this bot first started announcing Winners from the Official Result.
// Challenges that ended before it never get a Winner Announcement.
const winnersSince = async () => {
  const states = mongoose.connection.collection('botstates');
  await states.updateOne({ _id: 'winner-announcements' }, { $setOnInsert: { since: new Date() } }, { upsert: true });
  return (await states.findOne({ _id: 'winner-announcements' })).since;
};

const askBackend = async (path) => {
  const res = await fetch(`${backendBase()}${path}`, { headers: botHeaders(), signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`${path} ${res.status}`);
  return res.json();
};

// What the backend says about each of these Challenges, by id. One that can't be
// loaded is left out and gets its turn at the next check.
const askAboutEach = async (challenges, pathOf) => {
  const answers = new Map();
  for (const challenge of challenges) {
    const id = challenge._id.toString();
    try {
      answers.set(id, await askBackend(pathOf(id)));
    } catch (err) {
      console.error(`❌ Could not load scores for ${challenge.name}: ${err.message}`);
    }
  }
  return answers;
};

// Loads what the announcements module needs for the Challenges `pick` selects.
const loadContext = async (pick, participantFilter = {}) => {
  const now = new Date();
  // Saved dates may carry a time, which MongoDB would compare as text, so
  // Challenges are picked by day here instead of in the query.
  const challenges = (await Challenge.find({}).lean()).filter((c) => pick(c, dayOf(now, BOT_TIMEZONE)));
  const challengeId = { $in: challenges.map((c) => c._id.toString()) };
  const [participants, messages] = await Promise.all([
    ChallengeParticipant.find({ ...participantFilter, challengeId }).lean(),
    ChatMessage.find({ challengeId, isBot: true, $or: [{ messageType: { $ne: 'text' } }, { announcementKey: { $exists: true } }] })
      .select('challengeId userId messageType announcementKey timestamp cardData.weekIndex').lean(),
  ]);
  const people = await User.find({ googleId: { $in: participants.map((p) => p.userId) } }).select('googleId name picture steps').lean();
  return {
    challenges,
    context: {
      now,
      timeZone: BOT_TIMEZONE,
      posted: announcements.postedKeys(messages, BOT_TIMEZONE),
      participants: participants.map((p) => ({ ...p, joinedAt: p._id.getTimestamp() })),
      users: new Map(people.map((u) => [u.googleId, u])),
    },
  };
};

// Runs one kind of check: `findDue` returns the Announcements to send. Checks may
// overlap; the key on each Announcement keeps it from being posted twice.
const announce = async (label, findDue) => {
  if (!mongoConnected) return;
  try {
    for (const announcement of await findDue()) {
      console.log(`📣 ${label} ${announcement.key}: ${await deliver(announcement)}`);
    }
  } catch (err) {
    console.error(`❌ Error checking ${label}:`, err.message);
  }
};

const isUpcomingOrActive = (challenge, day) => !hasEndedBy(challenge, day);

const sendWeighInReminders = () => announce('Weigh-in reminder', async () => {
  const { challenges, context } = await loadContext(isActiveOn);
  return announcements.dueWeighInReminders(challenges, context);
});

const sendStartReminders = () => announce('Start reminder', async () => {
  const { challenges, context } = await loadContext(isUpcomingOrActive);
  return announcements.dueStartReminders(challenges, context);
});

const sendStepUpdate = (hour) => announce('Step update', async () => {
  const { challenges, context } = await loadContext(isActiveOn);
  return announcements.dueStepUpdates(challenges, { ...context, hour });
});

const checkStepGoals = (participantFilter) => announce('Step goal card', async () => {
  const { challenges, context } = await loadContext(isActiveOn, participantFilter);
  return announcements.dueStepGoalCards(challenges, context);
});

const checkBonuses = () => announce('Bonus card', async () => {
  const { challenges, context } = await loadContext((c, day) => c.scoringMode === 'v2' && isActiveOn(c, day));
  const leaderboards = await askAboutEach(challenges, (id) => `/api/leaderboard/${id}`);
  return announcements.dueBonusCards(challenges, { ...context, leaderboards });
});

const checkWeightLoss = () => announce('Weight-loss card', async () => {
  const { challenges, context } = await loadContext(isActiveOn);
  const { start, end } = dayBounds(addDays(dayOf(context.now, BOT_TIMEZONE), -1), BOT_TIMEZONE);
  const rows = await FitnessHistory.find({ userId: { $in: [...context.users.keys()] }, date: { $gte: start, $lt: end }, weight: { $gt: 0 } }).lean();
  return announcements.dueWeightLossCards(challenges, { ...context, yesterdaysWeights: new Map(rows.map((r) => [r.userId, r.weight])) });
});

const welcomeNewParticipants = () => announce('Welcome card', async () => {
  const { challenges, context } = await loadContext(isUpcomingOrActive);
  return announcements.dueWelcomes(challenges, context);
});

const announceWinners = () => announce('Winner', async () => {
  const { challenges, context } = await loadContext(hasEndedBy);
  const winnerContext = { ...context, since: await winnersSince() };
  const standings = await askAboutEach(announcements.awaitingWinner(challenges, winnerContext), (id) => `/api/leaderboard/${id}/standings`);
  return announcements.dueWinners(challenges, { ...winnerContext, standings });
});

let stepPointChangeStream = null;

// Checks a Participant's step goal card as soon as the backend saves their points.
// Only a head start: the check every 10 minutes finds the same cards.
const watchStepPoints = async () => {
  const support = await isChangeStreamSupported();
  if (!support.supported) {
    console.log(`ℹ️  Step goal cards are checked every 10 minutes only (change streams: ${support.reason})`);
    return;
  }
  stepPointChangeStream = ChallengeParticipant.watch([], { fullDocument: 'updateLookup' });
  stepPointChangeStream.on('change', ({ fullDocument }) => {
    const { _id, stepGoalPoints, lastStepPointTimestamp } = fullDocument || {};
    if (stepGoalPoints > 0 && lastStepPointTimestamp && dayOf(lastStepPointTimestamp, BOT_TIMEZONE) === today()) {
      checkStepGoals({ _id });
    }
  });
  stepPointChangeStream.on('error', (err) => {
    console.error('❌ Step point change stream error, checking every 10 minutes only:', err.message);
  });
};

// Challenges are given a Matrix room when they are created. Try again for one that
// didn't get it, so it receives copies too. Nothing in the app depends on this.
const ensureMatrixRooms = async () => {
  if (!mongoConnected || !matrixClient || !matrixConnected) return;
  try {
    const fiveMinutesAgo = Date.now() - 5 * 60 * 1000; // the backend may still be making the room of a new one
    const challenges = (await Challenge.find({}).lean())
      .filter((c) => !c.matrixRoomId && !hasEndedBy(c, today()) && c._id.getTimestamp() < fiveMinutesAgo);
    for (const challenge of challenges) {
      try {
        const matrixServerName = process.env.MATRIX_SERVER_NAME || 'fitapp.local';
        const roomAlias = `#challenge-${challenge._id}:${matrixServerName}`;
        let roomId = null;

        // First, try to resolve existing room alias
        try {
          const roomInfo = await matrixClient.getRoomIdForAlias(roomAlias);
          if (roomInfo && roomInfo.room_id) {
            console.log(`✅ Found existing Matrix room: ${roomInfo.room_id}`);
            roomId = roomInfo.room_id;
          }
        } catch (aliasErr) {
          // Alias doesn't exist, will create new room
        }

        // Create room if it doesn't exist
        if (!roomId) {
          const roomOptions = {
            preset: 'public_chat',
            name: `${challenge.name} - Fitness Challenge`,
            topic: `Fitness challenge: ${challenge.stepGoal || 10000} steps daily goal. Duration: ${challenge.startDate} to ${challenge.endDate}`,
            visibility: 'public'
          };

          try {
            roomOptions.room_alias_name = `challenge-${challenge._id}`;
            const createResponse = await matrixClient.createRoom(roomOptions);
            // Handle both string (old API) and object (new API) responses
            roomId = typeof createResponse === 'string' ? createResponse : (createResponse.room_id || createResponse);
            console.log(`✅ Created Matrix room: ${roomId}`);
          } catch (createErr) {
            // If alias is taken, create without alias
            if (createErr.data && createErr.data.errcode === 'M_ROOM_IN_USE') {
              delete roomOptions.room_alias_name;
              const createResponse = await matrixClient.createRoom(roomOptions);
              // Handle both string (old API) and object (new API) responses
              roomId = typeof createResponse === 'string' ? createResponse : (createResponse.room_id || createResponse);
              console.log(`✅ Created Matrix room (without alias): ${roomId}`);
            } else {
              throw createErr;
            }
          }
        }

        if (roomId) {
          await Challenge.updateOne({ _id: challenge._id }, { $set: { matrixRoomId: roomId } });
          console.log(`✅ Saved Matrix room ID to challenge ${challenge.name}`);
        }
      } catch (matrixErr) {
        console.error(`❌ Failed to create Matrix room for challenge ${challenge.name}:`, matrixErr.message);
      }
    }
  } catch (err) {
    console.error('❌ Error checking Matrix rooms:', err.message);
  }
};

// Sync all users' data from Google Fit
const syncAllUsersData = async () => {
  console.log('🔄 Starting daily sync of all users data...');
  if (!mongoConnected) {
    console.error('❌ Cannot sync user data: MongoDB not connected.');
    return;
  }

  try {
    const botSecret = process.env.BOT_SECRET || process.env.BOT_PASSWORD;
    const backendBaseUrl = process.env.BACKEND_API_URL || 'http://fitapp-backend:3000';
    const users = await User.find({}).select('_id googleId').lean();
    console.log(`🔍 Found ${users.length} users to sync.`);

    await runWithConcurrency(users, SYNC_CONCURRENCY, async (user) => {
      if (user.googleId) {
        try {
          const requestUrl = `${backendBaseUrl}/api/user/userdata?googleId=${user.googleId}`;
          const response = await fetch(requestUrl, {
            headers: botSecret ? { 'x-bot-secret': botSecret } : undefined
          });
          if (response.ok) {
            console.log(`✅ Successfully synced data for user ${redactEmail(user.email)}`);
          } else {
            console.error(`❌ Failed to sync data for user ${redactEmail(user.email)}: ${response.statusText}`);
          }
        } catch (err) {
          console.error(`❌ Error syncing data for user ${redactEmail(user.email)}:`, err.message);
        }
      }
    });
    console.log('✅ Finished daily sync of all users data.');
  } catch (err) {
    console.error('❌ Error fetching users for sync:', err.message);
  }
};

// Sync all users' steps (currently syncs all data)
const syncAllUsersSteps = async () => {
  // This function is an alias for syncAllUsersData because the backend endpoint syncs all data at once.
  console.log('🔄 Starting pre-update sync of all users steps...');
  await syncAllUsersData();
  console.log('✅ Finished pre-update sync of all users steps.');
};

// Set up cron jobs
const setupCronJobs = () => {
  const cronOptions = {
    timezone: BOT_TIMEZONE
  };

  // Daily sync at 12 AM (midnight)
  cron.schedule('0 0 * * *', () => {
    console.log('🔄 Running daily user data sync (midnight)...');
    syncAllUsersData();
  }, cronOptions);

  // Daily step updates at 12 PM (noon)
  cron.schedule('0 12 * * *', async () => {
    console.log('📊 Running daily step update (noon)...');
    await syncAllUsersSteps();
    sendStepUpdate(12);
  }, cronOptions);

  // Daily step updates at 6 PM
  cron.schedule('0 18 * * *', async () => {
    console.log('📊 Running daily step update (6 PM)...');
    await syncAllUsersSteps();
    sendStepUpdate(18);
  }, cronOptions);

  // Daily step updates at 9 PM
  cron.schedule('0 21 * * *', async () => {
    console.log('📊 Running daily step update (evening)...');
    await syncAllUsersSteps();
    sendStepUpdate(21);
  }, cronOptions);

  // Weigh-in reminders - check daily at 8 AM
  cron.schedule('0 8 * * *', () => {
    console.log('⚖️  Checking for weigh-in reminders...');
    sendWeighInReminders();
  }, cronOptions);

  // Weight loss celebrations - check daily at 9 AM (after weigh-in day)
  cron.schedule('0 9 * * *', () => {
    console.log('🎉 Checking for weight loss celebrations...');
    checkWeightLoss();
  }, cronOptions);

  // Challenge winner announcements - check daily at 10 AM
  cron.schedule('0 10 * * *', () => {
    console.log('🏆 Checking for challenge winners...');
    announceWinners();
  }, cronOptions);

  // Challenge start reminders - check daily at 8 AM
  cron.schedule('0 8 * * *', () => {
    console.log('📅 Checking for challenge start reminders...');
    sendStartReminders();
  }, cronOptions);

  // Check for new participants every 2 minutes (more frequent to catch new joins)
  setInterval(() => { welcomeNewParticipants(); ensureMatrixRooms(); }, 2 * 60 * 1000);

  // Step goal, goal bonus and weekly cards (every 10 minutes)
  setInterval(() => { checkStepGoals(); checkBonuses(); }, CARD_CHECK_INTERVAL_MS);
  // Step goal cards also as soon as the points are saved, where MongoDB supports it
  watchStepPoints();

  console.log('✅ Cron jobs and monitoring intervals set up');
  console.log('📋 Scheduled cron jobs:');
  console.log('   - Daily user data sync: 12:00 AM');
  console.log('   - Daily step updates: 12:00 PM, 6:00 PM, and 9:00 PM');
  console.log('   - Weigh-in reminders: 8:00 AM');
  console.log('   - Weight loss celebrations: 9:00 AM');
  console.log('   - Challenge winners: 10:00 AM');
  console.log('   - Challenge start reminders: 8:00 AM');
};

// Graceful shutdown
const shutdown = async (signal) => {
  console.log(`\n${signal} received. Shutting down gracefully...`);
  
  if (stepPointChangeStream) {
    try {
      await stepPointChangeStream.close();
    } catch (err) {
      console.error('Error closing step point change stream:', err.message);
    }
  }

  if (matrixClient) {
    try {
      await matrixClient.stopClient();
    } catch (err) {
      console.error('Error stopping Matrix client:', err.message);
    }
  }
  
  if (mongoConnected) {
    try {
      await mongoose.disconnect();
    } catch (err) {
      console.error('Error disconnecting MongoDB:', err.message);
    }
  }
  
  process.exit(0);
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// Error handlers
process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err);
  shutdown('uncaughtException');
});

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// Connects to Matrix, and tries again every 5 minutes for as long as it isn't
// connected. Resolves after the first attempt.
const keepMatrixConnected = async () => {
  try {
    if (!matrixConnected) await connectMatrix();
  } catch (err) {
    console.error('⚠️  Unexpected error during Matrix connection:', err.message);
  }
  setTimeout(keepMatrixConnected, 5 * 60 * 1000);
};

// Main startup
const start = async () => {
  try {
    console.log('🤖 Fitness Bot starting...');
    
    // Connect to MongoDB
    await connectMongo();
    await winnersSince().catch((err) => console.error('⚠️  Could not record when Winner announcements began, trying again at the next check:', err.message));
    
    // Announcements go to the app's chat, so they don't wait for Matrix.
    setupCronJobs();
    const matrixAttempt = keepMatrixConnected();

    // Initial checks. Give Matrix a moment first, so its rooms get their copies too.
    await Promise.race([matrixAttempt, sleep(30000)]);
    console.log('🔄 Running initial checks after startup...');
    welcomeNewParticipants();
    checkStepGoals();
    checkBonuses();

    console.log('✅ Bot process will stay alive. MongoDB:', mongoConnected ? 'connected' : 'disconnected', '| Matrix:', matrixConnected ? 'connected' : 'disconnected');
    
    // Keep process alive
    // The MongoDB connection and intervals will keep the event loop active
  } catch (err) {
    // Only exit if MongoDB fails (critical)
    if (!mongoConnected) {
      console.error('❌ Bot startup failed (MongoDB critical):', err.message);
      process.exit(1);
    } else {
      console.error('❌ Bot startup did not finish:', err.message);
    }
  }
};

// Start the bot
start();
