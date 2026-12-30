# Leave a Challenge before deleting the health data it uses

Users can delete the data FitApp stored from any one Data Source or Legacy Source. Deleting it while a Challenge still depends on it would change that Participant's score, and could change the Winner. So deletion is blocked while the User is a Participant in a Challenge that has started, has no Official Result yet and uses that source: either they are locked to it, or its data falls within the Challenge. A Challenge that ended without ever getting an Official Result doesn't block deletion.

Anyone who doesn't want to wait can leave the Challenge and delete straight away. A Challenge Admin can't leave until they hand over the role or delete the Challenge.

We rejected two alternatives. Making people wait for the Challenge to end could take weeks, and Oura's API agreement requires deletion within 72 hours of a request. Allowing deletion mid-Challenge would need extra scoring rules for lost days and a missing Starting Weight.

## Consequences

- Built for Google Health, WHOOP, Oura and the Legacy Sources (`fitapp-backend/services/health/deleteSourceData.js`).
- Deleting Oura data also deletes the record of agreement, so connecting again asks again. It works while Oura is switched off.
- Leaving must stay possible until the Official Result. If it is ever blocked earlier, people could be unable to delete their data in time.
- The Source Lock survives deletion, so deleting is not a way to switch Data Source ([ADR-0002](0002-data-source-locks-during-points-v2.md)).
- Someone who deletes and then rejoins may not get their deleted days back.
- Only weights synced from that source are deleted. Weights typed in by hand stay. Some weights could be either, such as a Starting Weight that matches no stored day; the User chooses whether those go too.
- Steps and activity of unknown origin are deleted, because they may be from that source.
- A running Classic Challenge also blocks deleting its Starting Weight, or the newest weight it scores from, when that weight is from before the Challenge. Otherwise typing a new Starting Weight could earn points.
- The bot's cards about the User for the deleted days go too. Its step updates stay, because they list everyone.
- Cards already copied to a Matrix room stay there: Matrix only holds copies ([ADR-0005](0005-announcements-do-not-depend-on-matrix.md)).
- After the Official Result, final points, rank, Weight Goal and Weight Progress (in Classic, Weight-loss Percentage) stay, even when the weights behind them are deleted.
- Covering Legacy Sources is a small exception to doing no new work on them, made for privacy.
- Deleting a Legacy Source's data is final: FitApp refuses anything more from it, because old versions of the app may still upload Google Fit data (`fitapp-backend/services/health/legacyStorage.js`). Signing in again doesn't undo that.
- Old uploads didn't name Google Fit, so days with their generic label, and weights of unknown origin (copies in Challenges included), count as a reason to offer deleting Google Fit data.
- Google ends all of FitApp's grants at once when one token is revoked. So FitApp only drops its own copy of a Google Fit token while Google Health is connected, and of a Google Health token while the User is on Google Fit.
