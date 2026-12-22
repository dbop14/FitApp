// Decides which Announcements are due and what they say. Pure: it takes the
// Challenges, standings, what has already been posted and the time, and returns
// the messages to send. Cron, MongoDB, push and Matrix live elsewhere (index.js,
// delivery.js).
//
// Each Announcement carries a `key` that names it for good. The app stores a key
// at most once, so an Announcement can never be posted twice.
const { savedDay, hasEndedBy, dayOf } = require('./challengeDays');

// A Winner that could not be announced is tried again at each daily run, this long.
const WINNER_RETRY_DAYS = 7;

const idOf = (challenge) => String(challenge._id);
const winnerKey = (challengeId) => `winner:${challengeId}`;
const firstName = (name) => String(name || 'Someone').split(' ')[0];
const fmt = (n) => (Number.isInteger(n) ? n.toLocaleString('en-US') : n.toFixed(1));

// 'Ann', 'Ann and Bob', 'Ann, Bob and Cy'
const joinNames = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

const announcement = (challenge, fields) => ({
  challengeId: idOf(challenge),
  roomId: challenge.matrixRoomId || null,
  sender: challenge.botName || 'Fitness Motivator',
  ...fields,
});

// Challenges that are over and may still get a Winner Announcement, so their
// standings are worth asking for. `since` is when Winners were first announced
// this way: a Challenge whose last day was over by then never gets one.
function awaitingWinner(challenges, { posted, since, now, timeZone }) {
  const today = dayOf(now, timeZone);
  const firstDay = dayOf(since, timeZone);
  return challenges.filter((c) => hasEndedBy(c, today) && savedDay(c.endDate) >= firstDay && !posted.has(winnerKey(idOf(c))));
}

const BREAKDOWN_LABELS = {
  classic: { steps: 'Step Goal Points', weightLoss: 'Weight Loss Points' },
  v2: { steps: 'Steps', goalBonus: 'Daily goal bonus', effort: 'Effort', strength: 'Strength', weekly: 'Weekly bonus', weightLoss: 'Weight loss' },
};

function winnerAnnouncement(challenge, result) {
  const winners = result.winners.map((id) => result.standings.find((row) => row.userId === id)).filter(Boolean);
  if (!winners.length) return null;
  const total = winners[0].points;
  const cardData = { totalPoints: total, challengeName: challenge.name, scoringMode: result.scoringMode };
  const base = { key: winnerKey(idOf(challenge)), messageType: 'winnerCard' };

  if (winners.length > 1) {
    const short = winners.map((w) => firstName(w.name));
    const names = joinNames(new Set(short).size === short.length ? short : winners.map((w) => w.name));
    return announcement(challenge, {
      ...base,
      message: `Challenge Complete! ${challenge.name} is a tie: ${names} win with ${fmt(total)} total points each!\n\nCongratulations on your dedication and hard work!`,
      cardData: { ...cardData, userName: names },
    });
  }

  const [winner] = winners;
  const name = firstName(winner.name);
  const lines = Object.entries(BREAKDOWN_LABELS[result.scoringMode] || BREAKDOWN_LABELS.classic)
    .map(([field, label]) => `- ${label}: ${fmt(winner.breakdown?.[field] || 0)}`);
  return announcement(challenge, {
    ...base,
    message: [
      `Challenge Complete! The winner of ${challenge.name} is ${name} with ${fmt(total)} total points!`,
      '', 'Breakdown:', ...lines, '',
      'Congratulations on your dedication and hard work!',
    ].join('\n'),
    cardData: { ...cardData, userName: name, breakdown: winner.breakdown },
    userId: winner.userId,
    userPicture: winner.picture || undefined,
  });
}

// Winners to announce now. `standings` maps a Challenge's id to the backend's
// standings (GET /api/leaderboard/:id/standings); one that could not be loaded is
// left out and gets its turn at the next run. The backend decides who won and
// whether that is final: `winners` is empty when the top score is 0.
function dueWinners(challenges, { standings, posted, since, now, timeZone }) {
  return awaitingWinner(challenges, { posted, since, now, timeZone }).flatMap((challenge) => {
    const result = standings.get(idOf(challenge));
    if (!result?.official || !result.winners?.length) return [];
    if (now - new Date(result.officialAt) > WINNER_RETRY_DAYS * 24 * 60 * 60 * 1000) return [];
    return winnerAnnouncement(challenge, result) || [];
  });
}

module.exports = { winnerKey, awaitingWinner, dueWinners };
