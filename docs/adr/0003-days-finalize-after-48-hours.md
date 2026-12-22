# Points v2 days finalize after 48 hours, then results freeze

Watches and phones often sync late, so scoring a day the moment it ends would cost people points they earned. Leaving days open forever would mean a result could always change. In Points v2, a day's steps and activity stay open for 48 hours after it ends and then lock. A Challenge's result becomes official 48 hours after its last day ends, and all scores freeze then, including Weight-loss Points.

The result doesn't wait for missing data. A day with no step data never finalizes, so waiting would let one unsynced watch hold up the result for everyone.

## Consequences

- The Winner is announced about three days after the end date, not the next morning.
- The freeze is one final count (`services/scoring/freezeResult.js`). After it, no sync, weight edit or leaderboard view changes a score.
- Nobody can join after the last day, or leave once the result is official. Otherwise a latecomer could win on old activity, or the runner-up could win because the Winner left.
- Classic is unaffected: its result is official as soon as the Challenge ends.
