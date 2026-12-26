# Leave a Challenge before deleting the health data it uses

Users can delete the data FitApp stored from any one Data Source or Legacy Source. Deleting it while a Challenge still depends on it would change that Participant's score, and could change the Winner. So deletion is blocked while the User is in a Challenge that uses the data, until its Official Result. Anyone who doesn't want to wait can leave the Challenge and delete straight away.

We rejected two alternatives. Making people wait for the Challenge to end could take weeks, and Oura's API agreement requires deletion within 72 hours of a request. Allowing deletion mid-Challenge would need extra scoring rules for lost days and a missing Starting Weight.

## Consequences

- Leaving must stay possible until the Official Result. If it is ever blocked earlier, people could be unable to delete their data in time.
- The Source Lock survives deletion, so deleting is not a way to switch Data Source ([ADR-0002](0002-data-source-locks-during-points-v2.md)).
- Someone who deletes and then rejoins may not get their deleted days back.
- After the Official Result, final points, rank and weight-loss percentage stay. The weights behind them are deleted.
