# Announcements go to the app's chat first; Matrix is an optional copy

The bot used to post every Announcement through Matrix and save it to the app's chat only once Matrix had accepted it. The app's chat never reads from Matrix, so a Matrix outage, or a Challenge with no Matrix room, silenced Announcements for everyone. We decided that an Announcement is saved to the app's chat and sent as a push notification first, then copied to Matrix if it is available.

We kept Matrix as a copy rather than removing it, so the existing rooms keep working. The cost is that a room can miss an Announcement that appears in the app.

## Consequences

- A Matrix failure must never block an Announcement or cause it to be posted again.
- Whether an Announcement has already been posted is decided from the app's own records, never from Matrix.
- A Challenge without a Matrix room still gets Announcements.
