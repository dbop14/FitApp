// Use after authenticateJWT. The :googleId (or :userId) route param must be the caller's own.
module.exports = function requireSelf(req, res, next) {
  const googleId = req.user && req.user.googleId;
  const target = req.params.googleId || req.params.userId;
  if (googleId && googleId === target) {
    return next();
  }
  return res.status(403).json({ error: 'Not allowed for this user' });
};
