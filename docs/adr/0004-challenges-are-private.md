# Challenges are private and joined by code

FitApp is for friends and family, and a Challenge exposes its Participants' steps and Weight-loss Percentage to each other. Actual weights are never shown to anyone but the Participant they belong to, not even the Challenge Admin. We decided that a Challenge Code is the only way to join, and that only Participants see a Challenge's leaderboard, Weight-loss Percentages and chat. We rejected a public list of Challenges to browse: it suits an app for strangers, not this one.

## Consequences

- Hiding actual weights isn't built yet ([#41](https://github.com/dbop14/FitApp/issues/41), and [#42](https://github.com/dbop14/FitApp/issues/42) for chat).
- New routes that touch a Challenge must check that the signed-in User is a Participant.
