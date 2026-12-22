// Who may touch a Challenge. Use after authenticateJWT on routes with a
// :challengeId param. The caller always comes from the verified token.
// Each guard loads the Challenge into req.challenge.
const Challenge = require('../models/Challenge');
const ChallengeParticipant = require('../models/ChallengeParticipant');
const User = require('../models/User');

// A person, not the bot's shared-secret identity.
function requireUser(req, res, next) {
  if (req.user && req.user.googleId) return next();
  return res.status(403).json({ error: 'Sign in as a user to do this' });
}

async function isParticipant(user, challenge) {
  if (!user.googleId) return false;
  return Boolean(await ChallengeParticipant.exists({ challengeId: challenge._id.toString(), userId: user.googleId }));
}

async function isChallengeAdmin(user, challenge) {
  if (!user.googleId) return false;
  if (challenge.admin) return challenge.admin === user.googleId;
  // Old challenges may have no admin stored: their creator is the Challenge Admin.
  if (!challenge.creatorEmail) return false;
  const account = await User.findOne({ googleId: user.googleId }).select('email').lean();
  return Boolean(account) && account.email === challenge.creatorEmail;
}

const guard = (isAllowed, message) => async (req, res, next) => {
  try {
    const { challengeId } = req.params;
    const challenge = /^[0-9a-f]{24}$/i.test(challengeId) ? await Challenge.findById(challengeId) : null;
    if (!challenge) return res.status(404).json({ error: 'Challenge not found' });
    if (!(await isAllowed(req.user, challenge))) return res.status(403).json({ error: message });
    req.challenge = challenge;
    return next();
  } catch (err) {
    console.error('Challenge access check failed:', err.message);
    return res.status(500).json({ error: 'Failed to check access to this challenge' });
  }
};

const NOT_PARTICIPANT = 'You are not a participant in this challenge';

module.exports = {
  requireUser,
  isChallengeAdmin,
  requireParticipant: guard(isParticipant, NOT_PARTICIPANT),
  requireParticipantOrBot: guard(async (user, challenge) => user.isBot || isParticipant(user, challenge), NOT_PARTICIPANT),
  requireChallengeAdmin: guard(isChallengeAdmin, 'Only the Challenge Admin can do this'),
};
