// Requests to Oura and its OAuth (https://cloud.ouraring.com/docs/authentication). Tokens
// are stored on the User and never logged. Neither is the revoke URL, which contains one.
//
// A refresh token works once: using it a second time ends the connection. So a refresh takes
// the User's turn (services/health/legacyStorage.js) and starts from the stored tokens, not
// from the ones on the User it was given: another sync may have loaded that User earlier.
const crypto = require('crypto');
const User = require('../models/User');
const {
  OURA_AUTH_URL, OURA_TOKEN_URL, OURA_REVOKE_URL, OURA_SCOPES, OURA_USER_AGENT, ouraClient,
} = require('../config/healthSources');
const { stillConnected, saveIfConnected } = require('../services/health/connection');
const { takeTurn } = require('../services/health/legacyStorage');

const STATE_TTL_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15 * 1000;

// What went wrong, as far as Oura's answer tells:
//   unauthorized  the connection no longer works
//   permission    a permission is missing
//   membership    there is no active Oura Membership
//   refused       a missing permission or no Membership; Oura didn't say which
//   temporary     anything else: an outage, a rate limit, a mistake on FitApp's side
// `lastError` is what a failed sync stores on the User (syncHealthHistory). During a sync
// 'refused' counts as the Membership, because connecting proved every permission.
const LAST_ERROR = { unauthorized: 'invalid_grant', permission: 'permission', membership: 'membership', refused: 'membership' };
class OuraError extends Error {
  constructor(message, kind) {
    super(message);
    this.kind = kind;
    this.lastError = LAST_ERROR[kind];
    this.fromSource = true; // Oura's answer, not a mistake in FitApp
  }
}

// Every request to Oura goes through here. -> { status, ok, json }, json null if it isn't any.
async function ouraRequest(what, url, { headers, ...options } = {}) {
  try {
    const res = await fetch(url, {
      ...options,
      headers: { ...headers, 'User-Agent': OURA_USER_AGENT },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* an error page, or empty */ }
    return { status: res.status, ok: res.ok, json };
  } catch (err) {
    throw new OuraError(`Oura ${what}: ${err.name}`, 'temporary');
  }
}

// Call this only when the User has just agreed to what other Participants will see: it
// saves the date. Returns Oura's page where they allow access.
async function buildAuthUrl(user) {
  const { clientId, redirectUri } = ouraClient();
  user.ouraConsentAt = new Date();
  user.ouraOAuthState = crypto.randomBytes(24).toString('hex');
  user.ouraOAuthStateExpiry = new Date(Date.now() + STATE_TTL_MS);
  await user.save();
  return `${OURA_AUTH_URL}?${new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: OURA_SCOPES.join(' '),
    state: user.ouraOAuthState,
  })}`;
}

// The User who started this connection, or null. A state works once.
async function consumeState(state) {
  if (typeof state !== 'string' || !/^[0-9a-f]{48}$/.test(state)) return null;
  return User.findOneAndUpdate(
    { ouraOAuthState: state, ouraOAuthStateExpiry: { $gt: new Date() }, ouraConsentAt: { $ne: null } },
    { $unset: { ouraOAuthState: '', ouraOAuthStateExpiry: '' } },
    { new: true },
  );
}

// OAuth errors that are about FitApp's settings or Oura's servers, not about the User's connection.
const NOT_THE_CONNECTION = new Set([
  'invalid_client', 'unauthorized_client', 'invalid_request', 'invalid_scope', 'unsupported_grant_type', 'server_error', 'temporarily_unavailable',
]);

async function tokenRequest(body) {
  const { clientId, clientSecret } = ouraClient();
  const { status, ok, json } = await ouraRequest('token', OURA_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...body }),
  });
  if (!ok) {
    // Oura doesn't document which error a used refresh token gives.
    const ended = [400, 401].includes(status) && !NOT_THE_CONNECTION.has(json?.error);
    throw new OuraError(`Oura token -> ${status} ${json?.error || ''}`, ended ? 'unauthorized' : 'temporary');
  }
  if (!json?.access_token) throw new OuraError(`Oura token -> ${status} without a token`, 'temporary');
  return {
    ouraAccessToken: json.access_token,
    ouraTokenExpiry: Date.now() + (json.expires_in || 3600) * 1000,
    ...(json.refresh_token && { ouraRefreshToken: json.refresh_token }),
  };
}

// -> the User's token fields
const exchangeCode = (code) => tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: ouraClient().redirectUri });
const refresh = (refreshToken) => tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });

const TOKEN_FIELDS = ['ouraAccessToken', 'ouraRefreshToken', 'ouraTokenExpiry'];
const isUsable = (user, rejected) => Boolean(user.ouraAccessToken) && user.ouraAccessToken !== rejected && user.ouraTokenExpiry - Date.now() > 60 * 1000;

// A valid access token, refreshed when needed. `rejected`: a token Oura just refused, so not
// to be used again whatever its expiry says.
async function ensureValidOuraToken(user, { rejected } = {}) {
  if (isUsable(user, rejected)) return user.ouraAccessToken;
  const done = await takeTurn(user.googleId);
  try {
    const stored = await User.findOne({ googleId: user.googleId, ...stillConnected(user, 'oura') });
    if (!stored) throw Object.assign(new Error('Oura was disconnected'), { code: 'disconnected' });
    if (!isUsable(stored, rejected)) {
      if (!stored.ouraRefreshToken) throw new OuraError('Oura token expired and no refresh token', 'unauthorized');
      stored.set(await refresh(stored.ouraRefreshToken));
      await saveIfConnected(stored, 'oura');
    }
    for (const field of TOKEN_FIELDS) {
      user[field] = stored[field];
      user.unmarkModified?.(field); // already stored: a later save may not put these back over newer ones
    }
    return user.ouraAccessToken;
  } finally {
    done();
  }
}

// Best effort: ends FitApp's access at Oura. `gone` holds the token fields the User had;
// they may already be deleted from the database, and nothing is stored.
async function revokeAccess(gone) {
  try {
    let token = gone.ouraAccessToken;
    if (!isUsable(gone) && gone.ouraRefreshToken) token = (await refresh(gone.ouraRefreshToken)).ouraAccessToken;
    if (!token) return;
    const { status, ok } = await ouraRequest('revoke', `${OURA_REVOKE_URL}?${new URLSearchParams({ access_token: token })}`, { method: 'POST' });
    if (!ok) console.warn(`Oura revoke -> ${status}`);
  } catch (err) {
    console.warn(err.message);
  }
}

module.exports = { TOKEN_FIELDS, OuraError, ouraRequest, buildAuthUrl, consumeState, exchangeCode, ensureValidOuraToken, revokeAccess };
