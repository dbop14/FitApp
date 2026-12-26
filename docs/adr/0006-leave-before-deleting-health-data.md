# Leave a Challenge before deleting the health data it uses

Users can delete the data FitApp stored from any one Data Source or Legacy Source. Deleting it while a Challenge still depends on it would change that Participant's score, and could change the Winner. So deletion is blocked while the User is a Participant in a Challenge that has started, has no Official Result yet and uses that source: either they are locked to it, or its data falls within the Challenge. A Challenge that ended without ever getting an Official Result doesn't block deletion.

Anyone who doesn't want to wait can leave the Challenge and delete straight away. A Challenge Admin can't leave until they hand over the role or delete the Challenge.

We rejected two alternatives. Making people wait for the Challenge to end could take weeks, and Oura's API agreement requires deletion within 72 hours of a request. Allowing deletion mid-Challenge would need extra scoring rules for lost days and a missing Starting Weight.

## Consequences

- Deletion isn't built yet ([#45](https://github.com/dbop14/FitApp/issues/45), [#46](https://github.com/dbop14/FitApp/issues/46), [#51](https://github.com/dbop14/FitApp/issues/51)), and neither is handing over the Challenge Admin role ([#9](https://github.com/dbop14/FitApp/issues/9)).
- Leaving must stay possible until the Official Result. If it is ever blocked earlier, people could be unable to delete their data in time.
- The Source Lock survives deletion, so deleting is not a way to switch Data Source ([ADR-0002](0002-data-source-locks-during-points-v2.md)).
- Someone who deletes and then rejoins may not get their deleted days back.
- Only weights synced from that source are deleted. Weights typed in by hand stay.
- After the Official Result, final points, rank and Weight-loss Percentage stay, even when the weights behind them are deleted.
- Covering Legacy Sources is a small exception to doing no new work on them, made for privacy.
