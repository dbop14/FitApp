const mongoose = require('mongoose');
const { encryptToken, decryptToken, isEncrypted, tokenKeyProblem } = require('../utils/tokenEncryption');

// The type of every access and refresh token: encrypted in the database, plain when read
// from or set on a User. A new source only has to give its token fields this type.
// `.lean()` and `User.collection` skip it and return the encrypted value.
const connectionToken = {
  type: String,
  connectionToken: true,
  set: (value, previous, schemaType) => encryptToken(value, schemaType.path),
  get: (value, schemaType) => decryptToken(value, schemaType.path),
};

const UserSchema = new mongoose.Schema({
  googleId: { type: String, required: true, unique: true },
  name: String,
  email: String,
  picture: String, // Add profile picture field
  steps: Number,
  weight: Number,
  // Last undated profile weight a source reported, in lbs. A new reading is logged only when
  // this changes, so a manual correction is not undone next sync. One field per source, so
  // switching doesn't compare two profiles and deleting one source's data leaves the other's.
  profileWeightLbs: Number, // WHOOP
  ouraProfileWeightLbs: Number,
  lastSync: Date,
  accessToken: connectionToken,
  refreshToken: connectionToken,
  tokenExpiry: Number,
  // 'google-fit' and 'fitbit' are legacy: kept for existing users, no longer selectable.
  // 'none' = signed up after Google Fit was retired and has not connected a source yet.
  // The default stays 'google-fit' so older records without the field keep their meaning.
  dataSource: { type: String, enum: ['google-fit', 'fitbit', 'google-health', 'whoop', 'oura', 'none'], default: 'google-fit' },
  fitbitAccessToken: connectionToken,
  fitbitRefreshToken: connectionToken,
  fitbitTokenExpiry: Number,
  fitbitUserId: String,
  // 'google-fit' or 'fitbit' once the User deleted that source's data. Leftover code for it
  // may store nothing after that (services/health/legacyStorage.js).
  deletedLegacySources: { type: [String], default: undefined },

  // Google Health API (additive). oauthType says which health integration the user
  // is on: unset/'fitbit' = legacy Fitbit or Google Fit, 'google' = Google Health.
  // These tokens are separate from the Google Fit grant above (accessToken, refreshToken).
  oauthType: { type: String, enum: ['fitbit', 'google'] },
  googleHealthAccessToken: connectionToken,
  googleHealthRefreshToken: connectionToken,
  googleHealthTokenExpiry: Number,
  googleHealthConnectedAt: Date,
  googleHealthLastError: String, // e.g. 'invalid_grant' when the user must reconnect
  maxHeartRate: Number, // for Effort from heart-rate samples; unset means config DEFAULT_MAX_HR
  // WHOOP (dataSource 'whoop'). Refresh tokens rotate on every refresh.
  whoopAccessToken: connectionToken,
  whoopRefreshToken: connectionToken,
  whoopTokenExpiry: Number,
  whoopUserId: String,
  whoopConnectedAt: Date,
  whoopLastError: String, // e.g. 'invalid_grant' when the user must reconnect
  whoopOAuthState: String, // 8-character nonce for the connect redirect
  whoopOAuthStateExpiry: Date,
  // Oura (dataSource 'oura'). Refresh tokens work once.
  ouraAccessToken: connectionToken,
  ouraRefreshToken: connectionToken,
  ouraTokenExpiry: Number,
  ouraConnectedAt: Date,
  // Why the last sync was refused; cleared by the next one that works. 'invalid_grant' or
  // 'permission': must reconnect. 'membership': the Oura Membership has probably lapsed.
  ouraLastError: String,
  // When the User last agreed to what other Participants see. Asked on every connect and
  // kept when they disconnect.
  ouraConsentAt: Date,
  ouraOAuthState: String, // one-time value for the connect redirect
  ouraOAuthStateExpiry: Date
});

const TOKEN_FIELDS = Object.keys(UserSchema.paths).filter((path) => UserSchema.paths[path].options.connectionToken);

// Responses and logs are made from these, so they never include a token, even an encrypted one.
function withoutTokens(doc, plain) {
  for (const field of TOKEN_FIELDS) delete plain[field];
  return plain;
}
UserSchema.set('toObject', { transform: withoutTokens });
UserSchema.set('toJSON', { transform: withoutTokens });

// Encrypts the tokens a stored User still has in plain text (from before #43), each only
// if it hasn't changed since `stored` was read: it may have been refreshed meanwhile.
UserSchema.statics.encryptPlainTokens = async function encryptPlainTokens(stored) {
  let encrypted = 0;
  for (const field of this.plainTokenFields(stored)) {
    const result = await this.collection.updateOne(
      { _id: stored._id, [field]: stored[field] },
      { $set: { [field]: encryptToken(stored[field], field) } },
    );
    encrypted += result.modifiedCount;
  }
  return encrypted;
};
UserSchema.statics.plainTokenFields = (stored) => TOKEN_FIELDS.filter((f) => stored[f] && !isEncrypted(stored[f]));
UserSchema.statics.TOKEN_FIELDS = TOKEN_FIELDS;

UserSchema.post('save', async function encryptOldTokens() {
  if (tokenKeyProblem()) return; // a script that doesn't use tokens
  const stored = { _id: this._id };
  for (const field of TOKEN_FIELDS) stored[field] = this.get(field, null, { getters: false });
  await this.constructor.encryptPlainTokens(stored);
});

module.exports = mongoose.model('User', UserSchema); 