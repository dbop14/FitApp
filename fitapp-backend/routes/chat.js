const express = require('express');
const router = express.Router();
const ChatMessage = require('../models/ChatMessage');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const User = require('../models/User');
const { requireParticipantOrBot } = require('../middleware/challengeAccess');
const { sendPushNotification } = require('./push');

// GET chat messages for a challenge
router.get('/:challengeId/messages', requireParticipantOrBot, async (req, res) => {
  const { challengeId } = req.params;
  
  // Validate challengeId
  if (!challengeId || challengeId === 'undefined' || challengeId === 'null') {
    return res.status(400).json({ error: 'Invalid challenge ID' });
  }
  
  try {
    // Get the most recent messages (sort descending, limit, then reverse for chronological order)
    const messages = await ChatMessage.find({ challengeId })
      .sort({ timestamp: -1 }) // Sort descending to get newest first
      .limit(100); // Limit to last 100 messages
    
    // Reverse to show oldest to newest for display (chronological order)
    messages.reverse();
    
    res.json(messages);
  } catch (err) {
    console.error('❌ Error fetching chat messages:', err);
    res.status(500).json({ error: 'Failed to fetch chat messages', details: err.message });
  }
});

// Cards about one Participant's steps, workouts or weight.
const HEALTH_CARDS = ['stepGoalCard', 'goalBonusCard', 'weeklyBonusCard', 'weightLossCard'];

// POST a new chat message
router.post('/:challengeId/messages', requireParticipantOrBot, async (req, res) => {
  const { challengeId } = req.params;
  const { sender, message, isBot = false, isSystem = false, isOwn = false } = req.body;
  // Only the bot may say who a message is from; a person always posts as themselves.
  const fromBot = Boolean(req.user.isBot);
  const userId = fromBot ? req.body.userId : req.user.googleId;
  
  if (typeof message !== 'string' || !message || (fromBot && !sender)) {
    return res.status(400).json({ error: 'Missing required fields: sender and message' });
  }
  
  try {
    if (!fromBot) {
      const user = await User.findOne({ googleId: userId });
      if (!user) {
        return res.status(403).json({ error: 'User not found in database' });
      }
      const verifiedSender = user.name || 'Participant';
      
      // Bot, system and card messages come only from the bot.
      const newMessage = new ChatMessage({
        challengeId,
        sender: verifiedSender,
        message,
        userId,
        userPicture: user.picture
      });
      
      await newMessage.save();
      
      console.log('✅ Chat message saved successfully:', { messageId: newMessage._id, challengeId, sender: verifiedSender, userId: newMessage.userId });
      
      // Send push notifications to all participants except the sender
      try {
        const participants = await ChallengeParticipant.find({ challengeId });
        
        const notificationTitle = verifiedSender;
        const notificationBody = message.length > 100 ? message.substring(0, 100) + '...' : message;
        
        for (const participant of participants) {
          // Skip notification for the sender
          if (participant.userId !== userId) {
            await sendPushNotification(
              participant.userId,
              notificationTitle,
              notificationBody,
              { challengeId }
            );
          }
        }
      } catch (pushError) {
        console.error('❌ Error sending push notifications:', pushError);
        // Don't fail the request if push notifications fail
      }
      
      res.status(201).json(newMessage);
    } else {
      // An Announcement carries a key and is saved and pushed only once. The unique
      // index decides, so it must exist before the first one is saved.
      const { announcementKey } = req.body;
      // Someone may leave and delete their health data between the bot reading it and
      // posting about it. Nothing to post then, and the bot must not try another way.
      if (HEALTH_CARDS.includes(req.body.messageType) && !(await ChallengeParticipant.exists({ challengeId, userId }))) {
        return res.json({ duplicate: true });
      }
      if (announcementKey !== undefined) {
        if (typeof announcementKey !== 'string' || !announcementKey) return res.status(400).json({ error: 'Invalid announcementKey' });
        await ChatMessage.createIndexes(); // not init(), which would remember one failure for good
      }
      const newMessage = new ChatMessage({
        announcementKey,
        challengeId,
        sender,
        message,
        isBot,
        isSystem,
        isOwn,
        userId: userId || undefined, // Store userId if provided even for bot/system messages
        userPicture: req.body.userPicture || undefined,
        messageType: req.body.messageType || 'text', // Support card message types
        cardData: req.body.cardData || undefined, // Support card data
        imageUrl: req.body.imageUrl || undefined // Support image URLs
      });
      
      try {
        await newMessage.save();
      } catch (err) {
        if (err.code === 11000 && err.keyPattern?.announcementKey) return res.json({ duplicate: true });
        throw err;
      }
      
      console.log('✅ Bot/system message saved successfully:', { messageId: newMessage._id, challengeId, sender, userId: newMessage.userId });
      
      // Send push notifications to all participants for bot/system messages
      try {
        const participants = await ChallengeParticipant.find({ challengeId });
        
        const notificationTitle = sender;
        const notificationBody = message.length > 100 ? message.substring(0, 100) + '...' : message;
        
        for (const participant of participants) {
          await sendPushNotification(
            participant.userId,
            notificationTitle,
            notificationBody,
            { challengeId }
          );
        }
      } catch (pushError) {
        console.error('❌ Error sending push notifications:', pushError);
        // Don't fail the request if push notifications fail
      }
      
      res.status(201).json(newMessage);
    }
  } catch (err) {
    console.error('❌ Error creating chat message:', err);
    res.status(500).json({ error: 'Failed to create chat message', details: err.message });
  }
});

module.exports = router; 