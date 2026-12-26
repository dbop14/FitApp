// Google Fit code still runs in the browser and on the server, and old versions of the app
// keep running on phones. After a User deletes a Legacy Source's data, none of it may be
// stored again. So whatever stores data or tokens from a Legacy Source takes its turn here
// first, after its last request to that source:
//
//   const done = await startStoring(googleId, source); // throws if the User deleted it
//   try { ...store... } finally { done(); }
//
// The deletion takes a turn too, so it never runs halfway through a sync or an upload.
// Turns are kept in memory: the backend is a single process.
const User = require('../../models/User');

const turns = new Map(); // googleId -> promise that settles when the last turn asked for is over

async function takeTurn(googleId) {
  const before = turns.get(googleId);
  let end;
  const turn = new Promise((resolve) => { end = resolve; });
  turns.set(googleId, turn);
  await before;
  return () => {
    if (turns.get(googleId) === turn) turns.delete(googleId);
    end();
  };
}

class SourceDeleted extends Error {
  constructor(source) {
    super(`This User deleted their ${source} data`);
    this.code = 'source_deleted';
  }
}

const hasDeleted = (user, source) => Boolean(user?.deletedLegacySources?.includes(source));

async function startStoring(googleId, source) {
  const done = await takeTurn(googleId);
  try {
    const user = await User.findOne({ googleId }).select('deletedLegacySources').lean();
    if (hasDeleted(user, source)) throw new SourceDeleted(source);
    return done;
  } catch (err) {
    done();
    throw err;
  }
}

// 410 tells the app to forget its own copies (fitapp-frontend/src/utils/healthCopies.js).
const refuseDeleted = (res) => res.status(410).json({
  error: 'You deleted your Google Fit data, so FitApp no longer takes any from Google Fit.', ignored: true,
});

module.exports = { takeTurn, startStoring, hasDeleted, refuseDeleted };
