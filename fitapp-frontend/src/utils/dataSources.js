// The Data Sources switched on for this server, as text: "Google Health, WHOOP or Oura".
// `status` is the answer of getDataSourceStatus. Empty when none is on.
export const availableSources = (status) => [
  status.googleHealthEnabled && 'Google Health',
  status.whoopEnabled && 'WHOOP',
  status.ouraEnabled && 'Oura',
].filter(Boolean).join(', ').replace(/, ([^,]+)$/, ' or $1')

export const OURA_DAY_NOTE = 'Oura\'s day runs from 4am to 4am, so steps you take between midnight and 4am count for the day before.'

// Shown while Oura refuses data. Its answer doesn't always give the reason, so this doesn't claim to be sure.
export const OURA_MEMBERSHIP_NOTE = 'Oura has stopped sharing your data, so your steps are not syncing. The usual reason is that your Oura Membership is no longer active. Check it in the Oura app: syncing starts again by itself once it is. If your Membership is active, disconnect Oura and connect it again.'
