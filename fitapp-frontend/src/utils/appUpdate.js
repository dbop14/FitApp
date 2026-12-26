// Keeps an installed app up to date without reinstalling it. The page knows the version it
// was loaded with; when the server has another one, reload.
const CHECK_EVERY_MS = 5 * 60 * 1000
const RETRY_WHEN_BUSY_MS = 15 * 1000
const RELOADED_FOR = 'fitapp_reloaded_for_version'

const runningVersion = () => document.querySelector('meta[name="app-version"]')?.content

// The query stops any cache on the way, including an older service worker, from answering.
const newestVersion = async () => {
  const res = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' })
  return res.ok ? (await res.json()).version : null
}

// Reloading would lose what someone is typing or filling in.
const isBusy = () => {
  if (document.querySelector('[role="dialog"]')) return true
  const fields = document.querySelectorAll('textarea, input:not([type=checkbox]):not([type=radio]):not([type=hidden])')
  return [...fields].some((field) => field === document.activeElement || field.value)
}

let retry = null

export const checkForUpdate = async () => {
  if (document.hidden) return
  try {
    const newest = await newestVersion()
    if (!newest || !runningVersion() || newest === runningVersion()) return
    // Once per version, so a reload that didn't help can't become a loop.
    if (sessionStorage.getItem(RELOADED_FOR) === newest) return
    if (isBusy()) {
      clearTimeout(retry)
      retry = setTimeout(checkForUpdate, RETRY_WHEN_BUSY_MS)
      return
    }
    sessionStorage.setItem(RELOADED_FOR, newest)
    if ('caches' in window) await Promise.all((await caches.keys()).map((key) => caches.delete(key)))
    window.location.reload()
  } catch {
    // Offline or the server is restarting: the next check tries again.
  }
}

export const startUpdateChecks = () => {
  let registration = null
  const check = () => {
    registration?.update().catch(() => {})
    checkForUpdate()
  }

  check()
  setInterval(check, CHECK_EVERY_MS)
  // Coming back to an installed app doesn't load the page again.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check() })
  window.addEventListener('pageshow', (event) => { if (event.persisted) check() })
  window.addEventListener('online', check)

  if (!('serviceWorker' in navigator)) return
  // sw.js takes over by itself (skipWaiting, clients.claim).
  navigator.serviceWorker.addEventListener('controllerchange', checkForUpdate)
  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
    .then((reg) => { registration = reg })
    .catch((err) => console.error('❌ Service Worker registration failed:', err))
}
