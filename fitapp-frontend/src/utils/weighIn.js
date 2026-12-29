// Weigh-in day helpers shared by the Dashboard, Weight History and the weight modal.

const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']

// Challenge dates are either 'YYYY-MM-DD' (local day) or ISO datetimes.
export const parseChallengeDate = (value) => {
  if (!value) return null
  let d
  if (String(value).includes('T')) {
    d = new Date(value)
  } else {
    const m = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/)
    d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(value)
  }
  d.setHours(0, 0, 0, 0)
  return d
}

// True when today is the challenge's weekly weigh-in day and the challenge is running.
export const isWeighInDayToday = (challenge, now = new Date()) => {
  if (!challenge?.weighInDay) return false
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const start = parseChallengeDate(challenge.startDate)
  const end = parseChallengeDate(challenge.endDate)
  if (start && today < start) return false
  if (end && today > end) return false
  return DAY_NAMES[today.getDay()] === String(challenge.weighInDay).toLowerCase()
}

// Points v2 counts only weights recorded on the Weigh-in Day. Null for Classic.
export const weighInDayNote = (challenge) => {
  if (challenge?.scoringMode !== 'v2' || !challenge.weighInDay) return null
  const day = challenge.weighInDay.charAt(0).toUpperCase() + challenge.weighInDay.slice(1)
  return `Only weights recorded on ${day} count in "${challenge.name}".`
}

// Local 'YYYY-MM-DD' for a date (defaults to today).
export const localYmd = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export const WEIGHT_SOURCE_NAMES = {
  manual: 'you',
  whoop: 'WHOOP',
  oura: 'Oura',
  'google-health': 'Google Health',
  'google-fit': 'Google Fit',
  fitbit: 'Fitbit',
}
