// A Challenge runs for whole days in the app's timezone, whatever time its dates were
// saved with. Mirrors the backend (services/scoring/officialResult.js).
const APP_TIMEZONE = 'America/New_York'

const today = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: APP_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date())

// Its last day is over (a Completed Challenge). False without an end date.
export const isChallengeOver = (challenge) => {
  const lastDay = String(challenge?.endDate || '').slice(0, 10)
  return Boolean(lastDay) && today() > lastDay
}

// Rankings can still change until the backend has frozen the Official Result.
export const rankingsTitle = (challenge) => (
  challenge?.officialResultAt ? 'Final rankings' : 'Rankings so far (not final yet)'
)
