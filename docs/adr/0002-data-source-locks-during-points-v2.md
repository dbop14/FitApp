# A Participant's Data Source locks during a Points v2 Challenge

Data Sources measure the same activity differently, so a Participant who could switch mid-Challenge could pick whichever reports more. In Points v2 we lock each Participant to the Data Source they joined with until the result is official. The cost is that someone who changes device mid-Challenge can't switch.

The one exception is a single move from a Legacy Source, or from no source, to a current Data Source. Without it, Participants on Google Fit or Fitbit would be stuck on a service that has shut down.

## Consequences

- After that move, past days that already have steps keep them, so the new Data Source can't change what was scored. It fills in days without steps, and takes over from the day of the move.
- The lock survives leaving and rejoining, and lasts through the 48 hours after the end date ([#7](https://github.com/dbop14/FitApp/issues/7)).
- Someone who leaves can't switch Data Source until that Challenge's result is official, even if they never rejoin.
