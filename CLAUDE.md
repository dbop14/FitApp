# FitApp

## Agent skills

### Issue tracker

Issues are tracked in GitHub Issues for `dbop14/FitApp`, using the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Uses the default label vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

## How this project works

FitApp is a private fitness-challenge app for friends and family, self-hosted at home and maintained by one person. Prefer simple solutions over scalable ones, but treat health data and sign-in security seriously.

- **`fitapp-frontend/`**: React PWA. Gets its data, including chat, from the backend. The exception is leftover code that calls Google Fit straight from the browser.
- **`fitapp-backend/`**: Express API on MongoDB. Syncs health data, runs scheduled jobs and does all scoring. Much of it is still in `index.js`, so check there as well as `routes/`: where both define the same route, `index.js` often wins.
- **`fitapp-bot/`**: posts reminders, achievements and Winners to Challenge chats. Reads the same MongoDB with its own copies of the models, so a schema change may be needed in both places.
- **Synapse**: Matrix server with a room per Challenge. The app reads chat from MongoDB, not from Synapse.

Before changing anything, know that:

- **Classic scoring is frozen.** New scoring work goes in Points v2 (`fitapp-backend/services/scoring/`, with its numbers in `config/scoringV2.js`). See `docs/adr/0001-classic-scoring-is-frozen.md`.
- **Google Fit and Fitbit are Legacy Sources.** Do no new work on them, except letting Users delete the data they left behind ([#46](https://github.com/dbop14/FitApp/issues/46)). Google Health, WHOOP and Oura are the current Data Sources.
- **Days are calendar days in `APP_TIMEZONE`** (America/New_York by default), not UTC. The one exception is Oura's daily steps: Oura's day runs from 4am to 4am and can't be split at midnight, so use its total for the day Oura gives it.
- **The glossary and ADRs describe the intended design.** Where the code differs, check GitHub Issues before assuming either is wrong.
- **Dev and production run in Docker on ZimaOS, managed by CasaOS**, whatever older docs say about Synology. CasaOS starts them from its own compose files, not from `development/` or `production/` here, so a new environment variable must also be added there. For production, edit that file and deploy as in "Updating Production" in `production/README.md`: saving in CasaOS fails and can leave containers stopped.
- **Dev runs from its own checkout on the Synology**, not from yours. After switching its branch, restart the dev backend and frontend: they don't reliably notice changed files.
- **Hostnames, ports and tunnels are fixed.** Read `docs/AI_CONFIGURATION_REFERENCE.md` before touching them.

Run tests with `npm test` in `fitapp-backend/` and `fitapp-bot/`.

Several sessions may work here at once. Before starting an issue, look for open pull requests and remote branches that already cover it, and fetch again before you push.

Branch from `main` and open a pull request back to `main`; there is no `develop` branch. Production builds from `main` on GitHub. See `docs/DEVELOPMENT_WORKFLOW.md`.
