# Classic scoring is frozen

FitApp has two Scoring Modes. Rather than migrate existing Challenges or retire Classic when Points v2 arrived, we kept both: Classic stays available with its rules exactly as they were, and all new scoring work goes into Points v2. This keeps past and running Classic Challenges fair, because nobody's score changes under rules they didn't sign up for.

## Consequences

- `fitapp-backend/test/classic-scoring.test.js` pins Classic's behaviour. Don't edit its expectations to make a change pass.
- Classic keeps its quirks. For example, it scores a weight from any day, where Points v2 needs a Weigh-in.
- New Challenges default to Points v2, set when a Challenge is created ([#4](https://github.com/dbop14/FitApp/issues/4)). The database default must stay `classic`, because older Challenges have no stored mode.
