# Challenges are private and joined by code

FitApp is for friends and family, and a Challenge exposes its Participants' steps and weights to each other. We decided that a Challenge Code is the only way to join, and that only Participants see a Challenge's leaderboard, weights and chat. We rejected a public list of Challenges to browse: it suits an app for strangers, not this one.

## Consequences

- New routes that touch a Challenge must check that the signed-in User is a Participant.
