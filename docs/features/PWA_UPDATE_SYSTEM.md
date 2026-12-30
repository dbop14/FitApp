# PWA Automatic Updates

An installed FitApp updates itself. Nobody should need to delete and reinstall it.

## How it works

Every build, and every start of the dev server, gets its own version (`vite-plugin-sw-version.js`). It is written to:

- `index.html`, as `<meta name="app-version">`: the version that is running
- `/version.json`: the newest version on the server
- `sw.js`, so the browser sees a new service worker

`src/utils/appUpdate.js` compares the first two when the app opens, when someone comes back to it, when it is back online, and every 5 minutes. If they differ, it clears the saved files and reloads.

- It waits while a dialog is open, or a text field is focused or has text in it, and looks again every 15 seconds.
- It reloads at most once for each new version, so it can't loop.

## When the app can't load

If the server restarts while the app is loading, some of its code is missing and nothing is drawn. `appUpdate.js` is part of that code, so a small script inside `index.html` handles this. If the app hasn't started 2 seconds after the page loads, it shows a message with a "Try again" button, waits until `/version.json` answers, clears the saved files and reloads. It waits longer after each failed try, up to a minute.

## What may be cached

| File | Rule |
|---|---|
| `sw.js`, `version.json` | Never (`no-store`). Without this, Cloudflare keeps `sw.js` and phones keep it for 4 hours |
| Pages and other files | Kept, but checked with the server each time (`no-cache`) |
| `/assets/*` in the service worker | Saved copy first. These files get a new name whenever they change |
| Everything else in the service worker | Network first, saved copy only when offline |

Production sets the headers in `public/serve.json`, which `serve` reads. The dev server sets them in `vite-plugin-sw-version.js`.

## Development container

It works the same way. After a `git pull`, restart the container so that it serves the new code as a new version:

```bash
docker restart fitapp-dev-frontend
```

Editing a file also counts as a new version if the container notices the edit. It may not when the code is on a network share, so restart it if in doubt.

## Checking it

```bash
# The version on the server. It changes with every build
curl -s https://fitapp.herringm.com/version.json

# Must say "no-store", and must not say "cf-cache-status: HIT"
curl -sI https://fitapp.herringm.com/sw.js
```

If a phone still shows an old version, close the app fully and open it again.
