// Points v2 shows tenths; Classic points are whole numbers.
export const formatPoints = (n) => {
  const v = Math.round((Number(n) || 0) * 10) / 10
  return Number.isInteger(v) ? String(v) : v.toFixed(1)
}

// The types of points in Points v2, in the order they are listed and stacked.
// Colors are in index.css (light and dark).
export const POINT_TYPES = [
  { key: 'steps', label: 'Steps', color: 'var(--points-steps)' },
  { key: 'goalBonus', label: 'Daily goal bonus', color: 'var(--points-goal)' },
  { key: 'effort', label: 'Effort Points', color: 'var(--points-effort)' },
  { key: 'strength', label: 'Strength', color: 'var(--points-strength)' },
  { key: 'weekly', label: 'Weekly bonus', color: 'var(--points-weekly)' },
  { key: 'weightLoss', label: 'Weight', color: 'var(--points-weight)' },
]

export const pointsHistoryPath = (challengeId, userId) => `/points-history/${challengeId}/${encodeURIComponent(userId)}`
