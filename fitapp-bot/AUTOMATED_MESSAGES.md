# Announcements posted by the bot

| Announcement | When it is checked | Due when | Message type |
|---|---|---|---|
| Weigh-in reminder | 8:00 | Today is the Weigh-in Day of an Active Challenge. "First weigh-in" wording on the first one | `weighInReminderCard` |
| Start reminder | 8:00 | The Challenge starts tomorrow. Gives the date of the first Weigh-in Day | `startReminderCard` |
| Weight-loss card | 9:00 | The Participant recorded a Weigh-in yesterday that is at least 0.1% below their Starting Weight. Says the percentage lost, never a weight or pounds. Not after the last day | `weightLossCard` |
| Winner | 10:00 | The backend reports an Official Result with a top score above 0. Tied Winners share one card | `winnerCard` |
| Daily step update | 12:00, 18:00, 21:00, after a sync | The Challenge is active and has Participants | `text` |
| Step goal card (Classic) | When points are saved, and every 10 minutes | A step point was earned for today | `stepGoalCard` |
| Goal bonus card (Points v2) | Every 10 minutes | Today's steps earned the goal bonus | `goalBonusCard` |
| Weekly bonus card (Points v2) | Every 10 minutes | The bonus of a week that is running or ended yesterday was earned. Not after the last day | `weeklyBonusCard` |
| Welcome card | Every 2 minutes | Someone joined in the last 24 hours and the Challenge isn't over | `welcomeCard` |

Times are in `APP_TIMEZONE` (America/New_York by default). Challenges run for whole days, from the start of the first day to the end of the last. A time saved with a start or end date is ignored.

## How it works

- **`announcements.js` decides** what is due and what it says. It takes the Challenges, standings, what has already been posted and the current time, and needs no database, cron or Matrix. `challengeDays.js` has the day rules.
- **`index.js` runs it** on the schedule above and loads what it needs. The backend does all scoring.
- **`delivery.js` sends it**: saved to the app's chat with a push notification first, through the backend, then copied to Matrix (`docs/adr/0005`). If the backend can't be reached, the message is saved straight to MongoDB without a push. A Challenge without a Matrix room, or with Matrix down, still gets everything in the app.

## Posted only once

Each Announcement has an `announcementKey`, such as `weigh-in:<challengeId>:2026-12-28`, saved with its chat message. A unique index allows each key once, so a restart, a retry or two overlapping checks can't post it twice. If Matrix misses its copy, it isn't sent again.

## When one is missed

- Reminders, weight-loss cards and step updates are skipped, not sent late.
- Step goal, goal bonus, weekly bonus and welcome cards are tried again at the next check while they are still due.
- The Winner is tried again daily for up to 7 days after the result is official. Challenges that ended before the bot first ran this version (`botstates` in MongoDB) never get one.

## Other bot messages

The backend posts "has weighed in" messages and the card for leaving a Challenge itself.

## Debugging

`docker logs fitapp-prod-bot --tail 100`. Each Announcement logs one line with its key and `posted`, `duplicate` (already in the chat) or `failed` (nothing was saved).
