# FitApp

A fitness-challenge app where friends compete on steps, workouts and reaching a weight goal. This glossary fixes the words used for its concepts.

## Language

### People

**User**:
Anyone with a FitApp account.

**Participant**:
A User in one particular Challenge. One User can be a Participant in several Challenges, with separate points in each.
_Avoid_: Member, player, competitor

**Challenge Admin**:
The Participant who runs a Challenge. Whoever creates the Challenge is its first Challenge Admin, and the role can pass to another Participant.
_Avoid_: Creator, owner, admin (unqualified)

**App Admin**:
A User trusted to run maintenance on FitApp as a whole. Unrelated to Challenge Admin.
_Avoid_: Admin (unqualified)

### Challenges and scoring

**Challenge**:
A competition between Participants with a start date, an end date, a Step Goal, a Weigh-in Day and one Scoring Mode. It runs for whole days, from the start of its first day to the end of its last.
_Avoid_: Competition, contest

**Challenge Code**:
The code a User enters to join a Challenge. Challenges are private, so the code is the only way in.
_Avoid_: Invite code, public challenge

**Upcoming Challenge**:
A Challenge that has not started.

**Active Challenge**:
A Challenge that is running now.
_Avoid_: Using this for the Challenge on screen

**Completed Challenge**:
A Challenge whose last day is over. It cannot be reopened.
_Avoid_: Past challenge

**Selected Challenge**:
The Challenge a User is currently viewing.
_Avoid_: Active challenge, current challenge

**Scoring Mode**:
The set of rules a Challenge uses to award points: Classic or Points v2.

**Classic**:
The original Scoring Mode: one point for each day the Step Goal is reached, plus Weight-loss Points. Its rules are frozen.

**Points v2**:
The current Scoring Mode and the default for new Challenges. It awards points for steps, reaching the Step Goal, Effort, strength sessions, weekly consistency and progress toward a Weight Goal.

**Step Goal**:
The daily step count a Challenge asks every Participant to reach.

**Effort**:
The raw daily measure of workout intensity in Points v2: moderate minutes count once and vigorous minutes count twice.
_Avoid_: Effort Points (for the raw number)

**Effort Points**:
The leaderboard points a Participant earns from Effort, up to a daily cap. 80 Effort earns 8 Effort Points.

**Max Heart Rate**:
The User's highest heart rate, estimated as 220 minus their age or typed in. Points v2 uses it to work out Effort when a Data Source gives no heart-rate zones. Once set, it can't change from the start of a Points v2 Challenge until its Official Result.

**Weight-loss Points**:
Classic's points for the percentage of Starting Weight lost, updated throughout the Challenge. Measured to the newest Weight Reading by the day it was recorded for, not when it was entered.
_Avoid_: Using this for Points v2

**Weight Points**:
Points v2's points for Weight Progress, updated throughout the Challenge. Only so much Weight Progress counts per week, and less for gaining than for losing; the rest counts in later weeks if it lasts. Measured to the newest Weigh-in by the day it was recorded for, not when it was entered.

**Points History**:
A Participant's points in one Points v2 Challenge, split by the day they were earned and by type. It always adds up to their score.

**Provisional Day**:
A day in a Points v2 Challenge whose activity can still change as late data arrives.

**Finalized Day**:
A day in a Points v2 Challenge whose steps and activity are locked and can no longer change.

**Official Result**:
The final standings of a Challenge, after which scores no longer change. Points v2 reaches it 48 hours after the last day ends, whatever data is missing; Classic reaches it when the Challenge ends.

**Winner**:
Every Participant at rank 1 in the Official Result, so tied Participants share the win. If the top score is 0, there is no Winner.

**Announcement**:
A message the bot posts to a Challenge's chat on its own, such as a weigh-in reminder or the Winner. The Winner is announced once per Challenge.
_Avoid_: Notification (for the chat message itself)

### Weight

**Weigh-in Day**:
The day of the week a Challenge sets for weighing in.

**Weigh-in**:
A weight recorded on the Weigh-in Day, whether entered by hand or synced.
_Avoid_: Check-in

**Weight Reading**:
Any recorded weight, on any day. Only one recorded on the Weigh-in Day is a Weigh-in.

**Starting Weight**:
The weight from a Participant's first Weigh-in in a Challenge, used as the baseline for Weight-loss Points and Weight Points. Classic is looser and also accepts a Weight Reading from another day.

**Weight Goal**:
What a Participant in a Points v2 Challenge aims for: to lose weight or to gain weight. Chosen on joining and fixed from then on, even if they leave and rejoin. Losing is the default, other Participants can see it, and Classic has none.
_Avoid_: Lean mass goal (FitApp can't tell muscle from fat)

**Weight Progress**:
In Points v2, the percentage of Starting Weight a Participant has moved toward their Weight Goal. It never goes below 0, and with the Weight Goal it is all other Participants see of someone's weight.

**Weight-loss Percentage**:
Classic's version of Weight Progress: the percentage of Starting Weight lost, never below 0.

### Health data

**Data Source**:
The service a User's steps, workouts and weight come from: Google Health, WHOOP or Oura.
_Avoid_: Health source, provider, tracker

**Legacy Source**:
A retired Data Source, Google Fit or Fitbit. It accepts no new connections, but data already collected from it stays valid.

**Source Lock**:
The rule that ties a Participant to one Data Source from joining a Points v2 Challenge until its Official Result, even if they leave and rejoin. The only exception is a single move from a Legacy Source, or from no source, to a current Data Source.
