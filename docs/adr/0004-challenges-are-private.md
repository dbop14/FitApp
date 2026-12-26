# Challenges are private and joined by code

FitApp is for friends and family, and a Challenge exposes its Participants' steps and weight-loss percentage to each other. Actual weights are never shown to anyone but the Participant they belong to. We decided that a Challenge Code is the only way to join, and that only Participants see a Challenge's leaderboard, weight-loss percentages and chat. We rejected a public list of Challenges to browse: it suits an app for strangers, not this one.

## Consequences

- The `isPublic` field and the endpoint that lists public Challenges are leftovers. Don't build on them; [#3](https://github.com/dbop14/FitApp/issues/3) removes them.
- New routes that touch a Challenge must check that the signed-in User is a Participant.
