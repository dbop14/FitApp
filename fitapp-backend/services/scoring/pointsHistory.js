// Points History: a Participant's points in a Points v2 Challenge, by the day they were
// earned and by type. Worked out on request and never stored, so it holds nothing a User
// has deleted (docs/adr/0006). Other Participants see it: it must never contain steps,
// raw Effort or weights (docs/adr/0004).
const ChallengeParticipant = require('../../models/ChallengeParticipant');
const { leaderboardFor } = require('./leaderboard');
const { isV2, engineInput } = require('./recountV2');
const { challengeDay, officialAt, scoresAreClosed } = require('./officialResult');
const { scoreChallengeV2, weightProgress, weightPoints, dayNumber, fromDayNumber } = require('./scoreChallengeV2');

const TYPES = ['steps', 'goalBonus', 'effort', 'strength', 'weekly', 'weightLoss'];
const round2 = (x) => Math.round(x * 100) / 100;
const noPoints = () => Object.fromEntries(TYPES.map((t) => [t, 0]));
const sum = (points) => round2(TYPES.reduce((total, t) => total + points[t], 0));

// The Weight Points a Participant had on each scored day.
function weightPointsByDay(scoredDays, weighIns, config) {
  const { startDate, startingWeight, weightGoal } = config;
  const startN = dayNumber(startDate);
  const weightOn = new Map(weighIns.map((w) => [dayNumber(w.date), Number(w.weight)]));
  let latest = null;
  return scoredDays.map(({ date }) => {
    const n = dayNumber(date);
    latest = weightOn.get(n) ?? latest;
    if (!latest || !(startingWeight > 0)) return 0;
    return weightPoints(weightProgress(startingWeight, latest, weightGoal), n - startN + 1, config, weightGoal).points;
  });
}

// Pure. The points of every scored day, adding up exactly to the engine's totals.
//   weekly:     on the day the block reaches enough active days
//   weightLoss: the change since the day before, so it can be negative
function dailyPoints(result, weighIns, config) {
  const weights = weightPointsByDay(result.days, weighIns, config);
  let activeDays = 0;
  return result.days.map((d, i) => {
    if (i % config.WEEK_LENGTH_DAYS === 0) activeDays = 0;
    if (d.active) activeDays += 1;
    const points = {
      steps: d.stepPoints,
      goalBonus: d.goalBonusPoints,
      effort: d.effortPoints,
      strength: d.strengthPoints,
      weekly: d.active && activeDays === config.WEEKLY_MIN_ACTIVE_DAYS ? config.WEEKLY_BONUS : 0,
      weightLoss: weights[i] - (weights[i - 1] || 0),
    };
    return { date: d.date, points, total: sum(points), provisional: d.provisional, noStepData: d.steps === null };
  });
}

function addUp(days) {
  const points = noPoints();
  for (const d of days) for (const t of TYPES) points[t] = round2(points[t] + (d.points?.[t] || 0));
  return points;
}

// The Challenge's 7-day blocks, up to its last day (or the end of this block, without an
// end date). Days still to come are only { date, future: true }.
function byWeek(days, { startDate, endDate, WEEK_LENGTH_DAYS }) {
  const startN = dayNumber(startDate);
  const length = endDate
    ? dayNumber(endDate) - startN + 1
    : Math.ceil(days.length / WEEK_LENGTH_DAYS) * WEEK_LENGTH_DAYS;
  const weeks = [];
  for (let first = 0; first < length; first += WEEK_LENGTH_DAYS) {
    const weekDays = [];
    for (let i = first; i < Math.min(first + WEEK_LENGTH_DAYS, length); i++) {
      weekDays.push(days[i] || { date: fromDayNumber(startN + i), future: true });
    }
    const points = addUp(weekDays);
    weeks.push({
      startDate: weekDays[0].date,
      endDate: weekDays.at(-1).date,
      points,
      total: sum(points),
      provisional: weekDays.some((d) => d.provisional),
      future: weekDays.every((d) => d.future),
      days: weekDays,
    });
  }
  return weeks;
}

const sameTotals = (a, b) => TYPES.every((t) => Math.abs((a[t] || 0) - (b[t] || 0)) < 0.005);

// Null if there is no such Participant, or the Challenge is Classic.
// `available` is false when the days no longer explain a final score, for example because
// their data was deleted since. The final totals still come along.
async function pointsHistoryFor(user, challenge, userId, now = new Date()) {
  if (!isV2(challenge)) return null;
  const row = (await leaderboardFor(user, challenge)).find((r) => r.userId === userId);
  const participant = row && await ChallengeParticipant.findOne({ challengeId: String(challenge._id), userId }).lean();
  if (!participant) return null;

  const closed = scoresAreClosed(challenge, now);
  const history = {
    challenge: { id: String(challenge._id), name: challenge.name, startDate: challengeDay(challenge.startDate), endDate: challengeDay(challenge.endDate) },
    participant: { userId, name: row.name, picture: row.picture, rank: row.rank, weightGoal: row.weightGoal },
    points: row.points,
    totals: row.breakdown,
    available: false,
    weeks: [],
  };
  if (!history.challenge.startDate) return history;

  const { days, weighIns, config } = await engineInput(challenge, participant, closed ? officialAt(challenge) || now : now);
  const result = scoreChallengeV2(days, weighIns, config);
  if (closed && !sameTotals(result.categories, row.breakdown)) return history;
  const daily = dailyPoints(result, weighIns, config).map((d) => (closed ? { ...d, provisional: false } : d));
  return {
    ...history,
    // Data may have synced since the leaderboard was read: use the totals of these days.
    points: closed ? row.points : result.total,
    totals: closed ? row.breakdown : result.categories,
    available: true,
    weeks: byWeek(daily, config),
  };
}

module.exports = { pointsHistoryFor, dailyPoints };
