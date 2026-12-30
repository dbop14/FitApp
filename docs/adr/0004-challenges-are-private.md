# Challenges are private and joined by code

FitApp is for friends and family, and a Challenge exposes its Participants' steps, Weight Goal and Weight Progress (in Classic, Weight-loss Percentage) to each other. Actual weights are never shown to anyone but the Participant they belong to, not even the Challenge Admin. We decided that a Challenge Code is the only way to join, and that only Participants see a Challenge's leaderboard, those percentages and chat. We rejected a public list of Challenges to browse: it suits an app for strangers, not this one.

## Consequences

- The server works out the percentage and saves it with the Official Result. It sends actual weights only to the User they belong to.
- Weight-loss cards in chat say and store only the percentage. Matrix rooms keep the pounds in cards posted before this.
- New routes that touch a Challenge must check that the signed-in User is a Participant.
