// Limits guesses at Challenge Codes, the only way into a Challenge.
// Kept in memory, so a backend restart clears it.
const MAX_WRONG_CODES = 10;
const WINDOW_MS = 15 * 60 * 1000;

const attempts = new Map(); // googleId -> times of recent attempts that weren't right

const recent = (userId) => (attempts.get(userId) || []).filter((time) => time > Date.now() - WINDOW_MS);

// Counts the attempt before the code is checked, so that many sent at once can't all
// get through. The route calls req.codeWasRight() to take it back.
function limitCodeGuesses(req, res, next) {
  const userId = req.user.googleId;
  const times = recent(userId);
  if (times.length >= MAX_WRONG_CODES) {
    return res.status(429).json({ error: 'Too many wrong challenge codes. Please wait 15 minutes and try again.' });
  }
  const now = Date.now();
  attempts.set(userId, [...times, now]);
  req.codeWasRight = () => {
    const left = recent(userId);
    const i = left.indexOf(now);
    if (i !== -1) left.splice(i, 1);
    if (left.length) attempts.set(userId, left);
    else attempts.delete(userId);
  };
  return next();
}

module.exports = { limitCodeGuesses };
