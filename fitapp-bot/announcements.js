// Decides which Announcements are due and what they say. Pure: it takes the
// Challenges, standings, what has already been posted and the time, and returns
// the messages to send. Cron, MongoDB, push and Matrix live elsewhere (index.js,
// delivery.js).
//
// Each Announcement carries a `key` that names it for good. The app stores a key
// at most once, so an Announcement can never be posted twice.
//
// Every due... function takes the Challenges and a context:
//   now, timeZone   the current time and the app's timezone
//   posted          a Set of keys already posted (see postedKeys)
//   participants    [{ challengeId, userId, ... }]
//   users           Map of userId -> { name, picture, steps }
// and a few take what else they need, described there.
const { addDays, weekdayOf, formatDay, dayOf, savedDay, isActiveOn, hasEndedBy, firstWeighInDay } = require('./challengeDays');

// A Winner that could not be announced is tried again at each daily run, this long.
const WINNER_RETRY_DAYS = 7;
// Joined longer ago than this: no welcome any more. Long enough to cover the bot
// being down for a while.
const WELCOME_HOURS = 24;
// Weeks whose 7-day block ended more than this many days ago are not announced
// (e.g. right after deploy, or a late sync completing an old week).
const WEEKLY_ANNOUNCE_GRACE_DAYS = 1;
const WEEK_DAYS = 7;
const HOUR_MS = 60 * 60 * 1000;

const idOf = (challenge) => String(challenge._id);
const stepGoalOf = (challenge) => challenge.stepGoal || 10000;
const isWeighInDay = (challenge, day) => weekdayOf(day) === String(challenge.weighInDay || '').toLowerCase();

const keys = {
  winner: (challengeId) => `winner:${challengeId}`,
  weighIn: (challengeId, day) => `weigh-in:${challengeId}:${day}`,
  start: (challengeId, startDay) => `start:${challengeId}:${startDay}`,
  stepUpdate: (challengeId, day, hour) => `step-update:${challengeId}:${day}:${hour}`,
  stepGoal: (challengeId, userId, day) => `step-goal:${challengeId}:${userId}:${day}`,
  goalBonus: (challengeId, userId, day) => `goal-bonus:${challengeId}:${userId}:${day}`,
  weeklyBonus: (challengeId, userId, weekIndex) => `weekly-bonus:${challengeId}:${userId}:${weekIndex}`,
  weightLoss: (challengeId, userId, weighInDay) => `weight-loss:${challengeId}:${userId}:${weighInDay}`,
  welcome: (challengeId, userId) => `welcome:${challengeId}:${userId}`,
};

// The keys of bot messages already in the chat. Cards from before keys existed get
// the key they would have today, so an update of the bot doesn't repeat them.
function postedKeys(messages, timeZone) {
  return new Set(messages.map((m) => {
    if (m.announcementKey) return m.announcementKey;
    const day = () => dayOf(new Date(m.timestamp), timeZone);
    switch (m.messageType) {
      case 'winnerCard': return keys.winner(m.challengeId);
      case 'welcomeCard': return keys.welcome(m.challengeId, m.userId);
      case 'stepGoalCard': return keys.stepGoal(m.challengeId, m.userId, day());
      case 'goalBonusCard': return keys.goalBonus(m.challengeId, m.userId, day());
      case 'weeklyBonusCard': return keys.weeklyBonus(m.challengeId, m.userId, m.cardData?.weekIndex);
      case 'weightLossCard': return keys.weightLoss(m.challengeId, m.userId, addDays(day(), -1));
      case 'weighInReminderCard': return keys.weighIn(m.challengeId, day());
      case 'startReminderCard': return keys.start(m.challengeId, addDays(day(), 1));
      default: return null;
    }
  }).filter(Boolean));
}

const firstName = (name) => String(name || 'Someone').split(' ')[0];
const fmt = (n) => (Number.isInteger(n) ? n.toLocaleString('en-US') : n.toFixed(1));

// 'Ann', 'Ann and Bob', 'Ann, Bob and Cy'
const joinNames = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

const activeOn = (challenges, day) => challenges.filter((c) => isActiveOn(c, day));
const notPosted = (announcements, posted) => announcements.filter((a) => !posted.has(a.key));

const announcement = (challenge, fields) => ({
  challengeId: idOf(challenge),
  roomId: challenge.matrixRoomId || null,
  sender: challenge.botName || 'Fitness Motivator',
  ...fields,
});

// Each of these Challenges with each of its Participants who has an account.
function eachParticipant(challenges, { participants, users }) {
  return challenges.flatMap((challenge) => participants
    .filter((p) => String(p.challengeId) === idOf(challenge) && users.has(p.userId))
    .map((participant) => {
      const user = users.get(participant.userId);
      return { challenge, participant, user, name: firstName(user.name) };
    }));
}

const personal = ({ userId }, { picture }) => ({ userId, userPicture: picture || undefined });

// --- Reminders and updates for everyone ---

// On every Weigh-in Day of an Active Challenge.
function dueWeighInReminders(challenges, { posted, now, timeZone }) {
  const today = dayOf(now, timeZone);
  return notPosted(activeOn(challenges, today).filter((c) => isWeighInDay(c, today)).map((challenge) => {
    const first = today === firstWeighInDay(challenge);
    return announcement(challenge, {
      key: keys.weighIn(idOf(challenge), today),
      messageType: 'weighInReminderCard',
      message: first
        ? 'Today is the first weigh-in day! Please log your current weight - this will be your starting weight for the challenge.'
        : 'Today is weigh-in day! Please log your current weight to track your progress.',
      cardData: {
        title: first ? 'First Weigh-In Day!' : 'Weigh-In Day!',
        subtitle: first ? 'Log your starting weight' : 'Log your current weight',
        challengeName: challenge.name,
      },
    });
  }), posted);
}

// The day before a Challenge starts.
function dueStartReminders(challenges, { posted, now, timeZone }) {
  const tomorrow = addDays(dayOf(now, timeZone), 1);
  return notPosted(challenges.filter((c) => savedDay(c.startDate) === tomorrow).map((challenge) => {
    const weighIn = firstWeighInDay(challenge);
    return announcement(challenge, {
      key: keys.start(idOf(challenge), tomorrow),
      messageType: 'startReminderCard',
      message: [
        `Reminder: The ${challenge.name} challenge starts tomorrow (${formatDay(tomorrow)})!`,
        ...(weighIn ? [`The first weigh-in day is ${formatDay(weighIn)}.`] : []),
        `Get ready to crush your daily step goal of ${fmt(stepGoalOf(challenge))} steps!`,
      ].join('\n\n'),
      cardData: {
        title: 'Challenge starts tomorrow',
        subtitle: weighIn ? `First weigh-in: ${formatDay(weighIn)}` : challenge.name,
        challengeName: challenge.name,
      },
    });
  }), posted);
}

// Everyone's steps so far today, highest first. `hour` is the scheduled hour of
// this update: a day has several.
function dueStepUpdates(challenges, { posted, now, timeZone, participants, users, hour }) {
  const today = dayOf(now, timeZone);
  return notPosted(activeOn(challenges, today).flatMap((challenge) => {
    const rows = eachParticipant([challenge], { participants, users })
      .map(({ name, user, participant }) => ({ name, steps: user.steps || participant.lastStepCount || 0 }))
      .sort((a, b) => b.steps - a.steps);
    if (!rows.length) return [];
    return announcement(challenge, {
      key: keys.stepUpdate(idOf(challenge), today, hour),
      messageType: 'text',
      message: `Here is an update of everyone's step goal progress for today!\n\n${rows.map((r) => `${r.name} - ${fmt(r.steps)}\n`).join('')}`,
    });
  }), posted);
}

// --- Cards about one Participant ---

// Classic: a Step Goal reached today. A point earned for an earlier day, synced
// late, gets no card. Points v2 has its bonus cards instead.
function dueStepGoalCards(challenges, { posted, now, timeZone, participants, users }) {
  const today = dayOf(now, timeZone);
  const classic = activeOn(challenges, today).filter((c) => c.scoringMode !== 'v2');
  return notPosted(eachParticipant(classic, { participants, users })
    .filter(({ participant: p }) => p.stepGoalPoints > 0 && p.lastStepPointTimestamp && dayOf(new Date(p.lastStepPointTimestamp), timeZone) === today)
    .map(({ challenge, participant, user, name }) => announcement(challenge, {
      key: keys.stepGoal(idOf(challenge), participant.userId, today),
      messageType: 'stepGoalCard',
      message: `${name} just earned a step point! Great job reaching your daily step goal of ${fmt(stepGoalOf(challenge))} steps. Keep up the momentum!`,
      cardData: {
        userName: name,
        stepCount: user.steps || participant.lastStepCount || stepGoalOf(challenge),
        stepGoal: stepGoalOf(challenge),
        achievement: 'Step Goal Achieved!',
      },
      ...personal(participant, user),
    })), posted);
}

// Points v2: the daily goal bonus once a day, and each week's bonus once.
// `leaderboards` maps a Challenge's id to the rows of GET /api/leaderboard/:id,
// which the backend recounts. The bot never scores anything itself.
function dueBonusCards(challenges, { posted, now, timeZone, leaderboards }) {
  const today = dayOf(now, timeZone);
  const v2 = activeOn(challenges, today).filter((c) => c.scoringMode === 'v2');
  return notPosted(v2.flatMap((challenge) => (leaderboards.get(idOf(challenge)) || []).flatMap((row) => {
    const name = firstName(row.name);
    const cards = [];
    if (row.today?.date === today && row.today.goalBonusPoints > 0) {
      cards.push(announcement(challenge, {
        key: keys.goalBonus(idOf(challenge), row.userId, today),
        messageType: 'goalBonusCard',
        message: `${name} hit the ${fmt(Number(row.stepGoal || 0))}-step goal today: +${fmt(row.today.goalBonusPoints)} bonus points!`,
        cardData: {
          userName: name, stepCount: row.today.steps ?? 0, stepGoal: row.stepGoal,
          points: row.today.goalBonusPoints, achievement: 'Daily Goal Bonus', date: today,
        },
        ...personal(row, row),
      }));
    }
    for (const week of row.weeks || []) {
      const weekEnd = addDays(week.startDate, WEEK_DAYS - 1);
      if (!(week.points > 0) || week.startDate > today || weekEnd < addDays(today, -WEEKLY_ANNOUNCE_GRACE_DAYS)) continue;
      cards.push(announcement(challenge, {
        key: keys.weeklyBonus(idOf(challenge), row.userId, week.index),
        messageType: 'weeklyBonusCard',
        message: `${name} was active ${week.activeDays} days in week ${week.index + 1}: +${fmt(week.points)} weekly bonus!`,
        cardData: {
          userName: name,
          weekIndex: week.index, // 0-based, as the engine reports it
          weekNumber: week.index + 1,
          activeDays: week.activeDays, points: week.points, achievement: 'Weekly Consistency Bonus',
        },
        ...personal(row, row),
      }));
    }
    return cards;
  })), posted);
}

// The percentage lost, or gained for someone whose Weight Goal is to gain. Rounded to one
// decimal like the backend does in services/scoring/weightLoss.js. Null without both weights.
function weightLossPercentage(startingWeight, weight, gaining) {
  if (!(startingWeight > 0 && weight > 0)) return null;
  const lost = ((startingWeight - weight) / startingWeight) * 100;
  return Math.round(Math.max(0, gaining ? -lost : lost) * 10) / 10;
}

// The day after a Weigh-in Day, for Participants whose Weigh-in that day was at least
// 0.1% from their Starting Weight toward their Weight Goal. Classic has no Weight Goal,
// so there it is always below. The card must hold no weight, only the percentage
// (docs/adr/0004). `yesterdaysWeights` maps a userId to the weight recorded
// for yesterday. None after the last day, also not for a Weigh-in on it.
function dueWeightLossCards(challenges, { posted, now, timeZone, participants, users, yesterdaysWeights }) {
  const today = dayOf(now, timeZone);
  const yesterday = addDays(today, -1);
  const weighedIn = activeOn(challenges, today).filter((c) => isActiveOn(c, yesterday) && isWeighInDay(c, yesterday));
  return notPosted(eachParticipant(weighedIn, { participants, users }).flatMap(({ challenge, participant, user, name }) => {
    const gaining = challenge.scoringMode === 'v2' && participant.weightGoal === 'gain';
    const percentage = weightLossPercentage(participant.startingWeight, yesterdaysWeights.get(participant.userId), gaining);
    if (!percentage) return [];
    return announcement(challenge, {
      key: keys.weightLoss(idOf(challenge), participant.userId, yesterday),
      messageType: 'weightLossCard',
      message: `Congratulations ${name}! You've ${gaining ? 'gained' : 'lost'} ${percentage.toFixed(1)}% of your starting weight since the start of the challenge. That's amazing progress - keep up the great work!`,
      cardData: { userName: name, weightLossPercentage: percentage, ...(gaining && { weightGoal: 'gain' }) },
      ...personal(participant, user),
    });
  }), posted);
}

// Someone who joined (`joinedAt`) within the last day, unless the Challenge is over.
function dueWelcomes(challenges, { posted, now, timeZone, participants, users }) {
  const today = dayOf(now, timeZone);
  const open = challenges.filter((c) => !hasEndedBy(c, today));
  return notPosted(eachParticipant(open, { participants, users })
    .filter(({ participant }) => now - participant.joinedAt <= WELCOME_HOURS * HOUR_MS)
    .map(({ challenge, participant, user, name }) => announcement(challenge, {
      key: keys.welcome(idOf(challenge), participant.userId),
      messageType: 'welcomeCard',
      message: `Welcome ${name} to the ${challenge.name} challenge! We're excited to have you on this fitness journey. Let's achieve our goals together!`,
      cardData: { userName: name, challengeName: challenge.name },
      ...personal(participant, user),
    })), posted);
}

// --- The Winner ---

// Challenges that are over and may still get a Winner Announcement, so their
// standings are worth asking for. `since` is when Winners were first announced
// this way: a Challenge whose last day was over by then never gets one.
function awaitingWinner(challenges, { posted, since, now, timeZone }) {
  const today = dayOf(now, timeZone);
  const firstDay = dayOf(since, timeZone);
  return challenges.filter((c) => hasEndedBy(c, today) && savedDay(c.endDate) >= firstDay && !posted.has(keys.winner(idOf(c))));
}

const BREAKDOWN_LABELS = {
  classic: { steps: 'Step Goal Points', weightLoss: 'Weight Loss Points' },
  v2: { steps: 'Steps', goalBonus: 'Daily goal bonus', effort: 'Effort Points', strength: 'Strength', weekly: 'Weekly bonus', weightLoss: 'Weight' },
};

function winnerAnnouncement(challenge, result) {
  const winners = result.winners.map((id) => result.standings.find((row) => row.userId === id)).filter(Boolean);
  if (!winners.length) return null;
  const total = winners[0].points;
  const cardData = { totalPoints: total, challengeName: challenge.name, scoringMode: result.scoringMode };
  const base = { key: keys.winner(idOf(challenge)), messageType: 'winnerCard' };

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
    if (now - new Date(result.officialAt) > WINNER_RETRY_DAYS * 24 * HOUR_MS) return [];
    return winnerAnnouncement(challenge, result) || [];
  });
}

module.exports = {
  postedKeys, dueWeighInReminders, dueStartReminders, dueStepUpdates, dueStepGoalCards, dueBonusCards,
  dueWeightLossCards, dueWelcomes, awaitingWinner, dueWinners };
