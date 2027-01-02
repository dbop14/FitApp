# Changelog

All notable changes to FitApp will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased] - UI overhaul

### Added
- Connecting a Data Source asks for the User's age, explains why, and saves 220 minus that age as their max heart rate.
  The age itself stays on the device, and the question can be skipped. Once set, the max heart rate can't change
  from the start of a Points v2 Challenge until its Official Result.
- Oura: gaps of up to 5 minutes between heart-rate samples count towards Effort when the samples on both sides are
  moderate or vigorous, at the lower of the two. Longer gaps still count for 60 seconds at most.
- On dev, the app no longer flashes unstyled while it waits for its font from Google.
- The app recovers by itself when it opens while the server is restarting, instead of staying on a white screen.
- Optional nightly backups for production: one encrypted restic backup of both databases, uploaded photos and Synapse's
  files, deleted after `BACKUP_KEEP_DAYS`, with a restore command. Off until `COMPOSE_PROFILES=backup`. See "Backup" in
  `production/README.md`, which replaces instructions that backed up an empty volume. Works with Synapse on PostgreSQL
  or SQLite.
- Oura can be connected as a Data Source. Its daily steps sync, and so does the weight in the Oura profile: a
  change is recorded on the day FitApp notices it, and a typed weight wins. It is off until `OURA_ENABLED=true` and the
  `OURA_*` settings are filled in (`.env.example`). Before connecting, Users agree to what other Participants will
  see. Oura's day runs from 4am to 4am.
- Oura workouts count in Points v2. Effort comes from heart rate during the workout and the User's max heart rate,
  which can now also be set with Oura; time without heart rate earns nothing. Strength workouts of 20 minutes or more
  count as strength sessions, also without heart rate, unless entered by hand. Housework earns no Effort.
- "Delete my data" in Data Source Settings removes everything FitApp stored from Google Health or WHOOP and
  ends the connection. While a Challenge still uses the data, the app names it and says to leave it or wait
  for its Official Result (`docs/adr/0006`). Disconnecting still only stops syncing.
- "Delete my data" also covers old Google Fit and Fitbit data, for Users who have some. After that FitApp takes
  nothing more from that source, also from older versions of the app that are still open on a phone.
- "Delete my data" covers Oura too, also while Oura is switched off. It deletes the record of agreement as well, so
  connecting again asks again.
- The privacy policy and terms cover Oura, what other Participants see of someone's weight, and how to delete one
  source's data. The sign-in and home pages name Oura only while it is on: `GET /api/auth/oura/enabled` tells them,
  without a sign-in.

### Security
- The logs no longer contain steps, weights or points, except while syncing from Google Fit or Fitbit. Logs
  written before this change may still contain them; the privacy policy says so.
- Access and refresh tokens of every Data Source and Legacy Source are encrypted in the database. The
  backend needs a `TOKEN_ENCRYPTION_KEY` to start: see `production/README.md`. After deploying, back up
  MongoDB and run `node scripts/encryptTokens.js --apply` in the backend container once, to encrypt
  existing tokens.
- Saving steps no longer sends the User's stored tokens back in the response, and failed Google and
  Fitbit calls no longer write tokens to the logs.
- Other Participants, the Challenge Admin included, see only a Weight-loss Percentage. The server works it
  out, saves it with the Official Result, and sends actual weights only to the User they belong to.
  `fitapp-backend/scripts/backfillWeightLossPercentage.js` fills in results that are already official.
- Bot: weight-loss cards and their notifications give the percentage lost, never pounds, and store no
  weights. After deploying, back up MongoDB and run `node scripts/removeWeightsFromCards.js --apply` in the
  backend container once, to rewrite the older cards.
- Challenges are private: every challenge, leaderboard and chat route checks who is signed in, and
  only Participants can see a Challenge. Joining needs the Challenge Code. Public challenges are gone.
- The token in a Google Health connect link no longer works as a sign-in.
- New Challenges get an invite-only Matrix room that isn't publicly listed.
  `fitapp-bot/make-rooms-private.js` does the same for existing rooms.
- After 10 wrong Challenge Codes in 15 minutes, a User has to wait before trying another.
- Challenge photos must really be JPG, PNG, GIF or WebP images; the file's name and label are ignored.

### Fixed
- Push notifications keep working after the server's VAPID keys are replaced: the app renews its subscription the next
  time it is opened.
- A day without step data shows as missing, not as 0 steps, on the Dashboard and in Steps History, for every source.
- Two sources connected at the same moment can no longer both use the one switch a Challenge allows: only one
  connects, and the other is refused.
- The privacy policy and terms give the date they last changed, not today's date. The older copy at
  `/privacy-policy.html` is gone, and that address leads to the current policy.
- An installed app updates itself when it is opened or returned to, without being deleted and reinstalled
- The app checks for new chat messages every 10 seconds again, not over 100 times a second.
- Challenge photos upload on a new server, and a failed photo no longer deletes the new challenge.
- Nobody can join a challenge after its last day, or leave it once its result is final
- The app keeps a challenge open until its last day ends, and says when rankings aren't final yet
- Only the Challenge Admin sees the delete button on completed challenges
- "Has weighed in" messages appear in the app's chat even without a Matrix room
- Bot: weigh-in reminders are sent again, and "first weigh-in" wording appears on the first Weigh-in Day
- Bot: Challenges saved with a start or end time get their start reminder and are covered from their
  first day to the end of their last
- Bot: goal bonus cards no longer repeat in the evening when the bot runs in UTC

### Changed
- Each day records where its steps, its activity and its weight came from separately.
  Typing in a weight no longer hides the Data Source of the day's steps, and Google Fit and Fitbit no
  longer replace a typed weight. After deploying, back up MongoDB and run
  `node scripts/recordDayOrigins.js --apply` in the backend container once, to record it on existing days.
- Points v2: a day with steps and a typed weight now becomes a Finalized Day like any other
- Creating a challenge no longer asks for a start and end time, which had no effect: a challenge runs
  for whole days
- Bot: the start reminder gives the date of the first Weigh-in Day instead of asking for a Starting Weight
- Points v2: the Data Source lock lasts until the result is official, 48 hours after the last day,
  and stays in place if someone leaves and rejoins. The one-time move from Google Fit or Fitbit can now
  go to WHOOP as well as Google Health, and past days that already have steps keep them.
- Points v2: Starting Weight comes only from a Participant's first Weigh-in. A weight from another
  day is still saved, and the app says that it won't count. Classic is unchanged.
- Bot: every Announcement appears in the app's chat even when Matrix is down or a Challenge has no Matrix
  room, and is posted only once
- Bot: the weight-loss card goes only to Participants whose Weigh-in the day before was below their
  Starting Weight, and the welcome card only to people who joined in the last 24 hours
- Bot: the Winner is announced once, at 10:00 after the result is official, in both scoring modes. Tied
  Winners share one card, and there is no Winner if the top score is 0. A failed announcement is tried
  again daily for up to 7 days
- Scores freeze at the Official Result: when a Classic challenge ends, and 48 hours later for Points v2.
  After a challenge's last day its dates can't change either.
- A challenge's rules are fixed once it starts: the step goal, start date, weigh-in day and scoring mode
  can't change, and the end date can only move later. Before that, all of them can now be edited in the
  app. The "End" button, which never saved anything, is gone.
- New Challenges use Points v2 unless Classic is chosen
- Wording matches the glossary: Participant, Challenge Admin, Effort (the raw number) and Effort Points
- New app shell: bottom tab bar on phones, icon rail on tablets, full sidebar on desktop
- Sticky blue-gradient page headers; gradients used as accents (headers, steps hero, chat cards)
- Card-based layouts redesigned for phone, tablet and desktop (multi-column grids on larger screens)
- One consistent stroke icon set (`components/ui/Icon.jsx`); all emojis removed from the UI
- Steps and weight charts rebuilt as responsive, theme-aware SVG charts
- Shared Modal (bottom sheet on phones), Button, Card, Avatar, Switch and EmptyState components

### Added
- A Challenge Admin can hand the role to another Participant, and can then leave the Challenge
- Dark mode: follows the device setting, with a quick toggle in the header/sidebar and a
  Light / Dark / System choice under Settings > Appearance

### Removed
- Unused components and styles (old Header, Navbar, MetricCard, StatusCard, ParticipantCard,
  LeaderboardStyles.css, DashboardStyles.css, and others)

## [1.0.0] - 2026-01-04

### Added
- Initial production release of FitApp
- User authentication with Google OAuth
- Fitness challenge creation and management
- Step tracking integration with Google Fit
- Weight tracking with manual entries
- Leaderboard system for challenges
- Real-time chat with Matrix/Synapse integration
- Motivational bot for milestone recognition
- Push notifications for milestones and messages
- Responsive web interface with PWA support
- Docker-based deployment setup

### Infrastructure
- Git repository initialized with branching strategy
- Development workflow documentation
- Environment variable templates
- Docker Compose configuration for all services

---

## [Unreleased]

### Planned
- Additional features will be documented here as they're developed

---

## Version History

- **v1.0.0** (2026-01-04): First production release

