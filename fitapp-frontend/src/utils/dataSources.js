// The Data Sources switched on for this server, as text: "Google Health, WHOOP or Oura".
// `status` is the answer of getDataSourceStatus. Empty when none is on.
export const availableSources = (status) => [
  status.googleHealthEnabled && 'Google Health',
  status.whoopEnabled && 'WHOOP',
  status.ouraEnabled && 'Oura',
].filter(Boolean).join(', ').replace(/, ([^,]+)$/, ' or $1')

// The same for pages where nobody is signed in: Oura only while it is switched on.
export const publicSources = (ouraEnabled) => availableSources({ googleHealthEnabled: true, whoopEnabled: true, ouraEnabled })

export const OURA_DAY_NOTE = 'Oura\'s day runs from 4am to 4am, so steps you take between midnight and 4am count for the day before.'

export const OURA_WORKOUT_NOTE = 'Effort comes from your heart rate, so wear your ring during workouts. Strength workouts count without it, but not when you enter them by hand.'

export const OURA_WEIGHT_NOTE = 'Entering your weight in FitApp is more reliable, especially on a Weigh-in Day. Oura only shares the weight in your profile, without a date, so FitApp records a change on the day it notices it.'

// Shown while Oura refuses data. Its answer doesn't always give the reason, so this doesn't claim to be sure.
export const OURA_MEMBERSHIP_NOTE = 'Oura has stopped sharing your data, so your steps, workouts and weight may not be syncing. The usual reason is that your Oura Membership is no longer active. Check it in the Oura app: syncing starts again by itself once it is. If your Membership is active, disconnect Oura and connect it again.'
