// Is a connection still the one a sync or token refresh started with? The User may
// disconnect, or delete the source's data, while it runs. Its tokens may not be written
// back after that, also when the User has connected again since.

const User = require('../../models/User');

const FIELD_PREFIX = { 'google-health': 'googleHealth', whoop: 'whoop', oura: 'oura' };

// A filter that matches the stored User only while the connection `user` was loaded with exists.
function stillConnected(user, source) {
  const prefix = FIELD_PREFIX[source];
  return {
    [`${prefix}ConnectedAt`]: user[`${prefix}ConnectedAt`] ?? null,
    $or: [{ [`${prefix}RefreshToken`]: { $ne: null } }, { [`${prefix}AccessToken`]: { $ne: null } }],
  };
}

// user.save(), but it rejects without writing anything if that connection is gone.
const saving = new WeakMap(); // User -> saves under way: a sync's requests can each refresh the token
async function saveIfConnected(user, source) {
  user.$where = stillConnected(user, source); // Mongoose adds this to the filter of the save
  saving.set(user, (saving.get(user) || 0) + 1);
  try {
    await user.save();
  } finally {
    saving.set(user, saving.get(user) - 1);
    if (!saving.get(user)) user.$where = undefined;
  }
}

// Why the source refused the last sync, for the reconnect banner and the settings page.
const lastErrorField = (source) => `${FIELD_PREFIX[source]}LastError`;
async function recordError(user, source, lastError) {
  await User.updateOne({ googleId: user.googleId, ...stillConnected(user, source) }, { $set: { [lastErrorField(source)]: lastError } });
}

module.exports = { stillConnected, saveIfConnected, recordError, lastErrorField };
