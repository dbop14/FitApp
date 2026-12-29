// Copies of health data and tokens that this browser keeps outside UserContext.

const HISTORY_KEYS = [
  'fitapp_dashboard_', 'fitapp_stepsHistory_', 'fitapp_weightHistory_',
  'fitapp_chat_messages_', 'fitapp_chat_last_sync_', // the bot's cards; they load again
]

const removeStartingWith = (storage, prefixes) => {
  Object.keys(storage)
    .filter((key) => prefixes.some((prefix) => key.startsWith(prefix)))
    .forEach((key) => storage.removeItem(key))
}

export const forgetGoogleFitToken = () => {
  localStorage.removeItem('fitapp_access_token')
  localStorage.removeItem('fitapp_access_token_expiry')
}

// After "Delete my data". Unsent chat messages stay.
export const forgetDeletedSource = (source) => {
  if (source === 'google-fit') forgetGoogleFitToken()
  removeStartingWith(localStorage, HISTORY_KEYS)
  removeStartingWith(sessionStorage, HISTORY_KEYS)
}

// The server answers 410 to Google Fit tokens and data once the User deleted theirs, maybe
// on another device.
export const GOOGLE_FIT_DELETED = 'You deleted your Google Fit data, so it no longer syncs. Connect a new source in Data Source Settings.'
