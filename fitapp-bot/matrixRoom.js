const { savedDay } = require('./challengeDays');

// The Matrix room for a Challenge. Challenges are private (ADR-0004), so the room is
// invite-only and not in the public directory. The backend's POST /api/challenge asks
// for the same kind of room, with the same Matrix account, so the bot is already in it.
const roomOptions = (challenge) => ({
  preset: 'private_chat',
  visibility: 'private',
  name: `${challenge.name} - Fitness Challenge`,
  topic: `Fitness challenge: ${challenge.stepGoal || 10000} steps daily goal. Duration: ${savedDay(challenge.startDate)} to ${savedDay(challenge.endDate)}`,
  room_alias_name: `challenge-${challenge._id}`,
});

module.exports = { roomOptions };
