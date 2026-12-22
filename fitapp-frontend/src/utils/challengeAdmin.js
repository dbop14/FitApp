// Is this user the Challenge Admin? Mirrors the backend (middleware/challengeAccess.js),
// which enforces it: whoever created the challenge counts only when an old challenge
// has no admin stored.
export const isChallengeAdmin = (challenge, user) => {
  if (!challenge || !user) return false
  if (challenge.admin) return challenge.admin === user.sub
  return Boolean(challenge.creatorEmail) && challenge.creatorEmail === user.email
}
