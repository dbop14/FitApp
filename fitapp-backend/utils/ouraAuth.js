// OAuth for the Oura API. Tokens are stored on the User and never logged.
// https://cloud.ouraring.com/docs/authentication
//
// Refresh tokens work once, so refreshes for a User run one at a time, start from the
// stored token (the caller's copy may be older) and always save the new one.
const crypto = require('crypto');
const User = require('../models/User');
const {
  OURA_AUTH_URL, OURA_TOKEN_URL, OURA_REVOKE_URL, OURA_SCOPES, OURA_USER_AGENT, ouraClient,
} = require('../config/healthSources');
const { stillConnected, saveIfConnected } = require('../services/health/connection');

const STATE_TTL_MS = 10 * 60 * 1000;

const authError = (message, code, status) => Object.assign(new Error(message), { code, status });

// Saves a fresh state on the User and returns Oura's consent URL.
async function buildAuthUrl(user) {
  const { clientId, redirectUri } = ouraClient();
  const state = crypto.randomBytes(24).toString('base64url');
  user.ouraOAuthState = state;
  user.ouraOAuthStateExpiry = new Date(Date.now() + STATE_TTL_MS);
  await user.save();
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: OURA_SCOPES.join(' '), // left out, Oura would ask for every permission it has
    state,
  });
  return `${OURA_AUTH_URL}?${params}`;
}

// The User a state belongs to, or null. One use only: finding it clears it.
async function consumeState(state) {
  if (!/^[\w-]{32}$/.test(String(state || ''))) return null;
  return User.findOneAndUpdate(
    { ouraOAuthState: state, ouraOAuthStateExpiry: { $gt: new Date() } },
    { $unset: { ouraOAuthState: '', ouraOAuthStateExpiry: '' } },
    { new: true },
  );
}

async function tokenRequest(body) {
  const { clientId, clientSecret } = ouraClient();
  const res = await fetch(OURA_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': OURA_USER_AGENT },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...body }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw authError(`Oura token endpoint ${res.status}: ${json.error || 'unknown'}`, json.error, res.status);
  return json;
}

const expiryOf = (t) => Date.now() + (t.expires_in || 3600) * 1000;

async function exchangeCode(code) {
  const { redirectUri } = ouraClient();
  const t = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
  return {
    accessToken: t.access_token,
    refreshToken: t.refresh_token,
    expiry: expiryOf(t),
    scope: t.scope || '', // not documented, so it may be missing
  };
}

const isValid = (user, rejected) => Boolean(user.ouraAccessToken) && user.ouraAccessToken !== rejected
  && user.ouraTokenExpiry - Date.now() > 60 * 1000;

// Brings the caller's copy up to date. Not as a change of its own: a later save of that
// copy may not put these tokens back over newer ones.
const TOKEN_STATE = ['ouraAccessToken', 'ouraRefreshToken', 'ouraTokenExpiry', 'ouraLastError'];
function copyTokens(from, to) {
  for (const field of TOKEN_STATE) {
    to[field] = from[field];
    to.unmarkModified?.(field);
  }
}

async function refreshStored(user, rejected) {
  const stored = await User.findOne({ googleId: user.googleId, ...stillConnected(user, 'oura') });
  if (!stored) throw authError('Oura was disconnected', 'disconnected');
  if (isValid(stored, rejected)) return stored; // another sync refreshed it meanwhile
  try {
    if (!stored.ouraRefreshToken) throw authError('Oura token expired and no refresh token', 'invalid_grant');
    const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: stored.ouraRefreshToken });
    stored.ouraAccessToken = t.access_token;
    stored.ouraTokenExpiry = expiryOf(t);
    if (t.refresh_token) stored.ouraRefreshToken = t.refresh_token;
    if (stored.ouraLastError === 'invalid_grant') stored.ouraLastError = undefined;
  } catch (err) {
    // 'invalid_client' is FitApp's own setup, which reconnecting can't fix.
    if (err.code === 'invalid_grant' || ([400, 401].includes(err.status) && err.code !== 'invalid_client')) {
      stored.ouraLastError = 'invalid_grant';
      await saveIfConnected(stored, 'oura').catch(() => {});
      copyTokens(stored, user);
    }
    throw err;
  }
  await saveIfConnected(stored, 'oura');
  return stored;
}

const refreshing = new Map(); // googleId -> Promise<User>

// Returns a valid access token, refreshing when needed. `rejected` is a token Oura has
// just refused although it hadn't expired.
async function ensureValidOuraToken(user, { rejected } = {}) {
  if (!user.ouraRefreshToken && !user.ouraAccessToken) throw authError('Oura not connected', 'not_connected');
  if (isValid(user, rejected)) return user.ouraAccessToken;
  if (!refreshing.has(user.googleId)) {
    refreshing.set(user.googleId, refreshStored(user, rejected).finally(() => refreshing.delete(user.googleId)));
  }
  copyTokens(await refreshing.get(user.googleId), user);
  return user.ouraAccessToken;
}

// Oura answers 403 when the Oura Membership has lapsed. Reconnecting doesn't help then, so
// it is kept apart from 'invalid_grant'.
async function setMembershipLapsed(user, lapsed) {
  if (lapsed === (user.ouraLastError === 'membership')) return;
  user.ouraLastError = lapsed ? 'membership' : undefined;
  user.unmarkModified?.('ouraLastError');
  await User.updateOne(
    { googleId: user.googleId, ...stillConnected(user, 'oura') },
    lapsed ? { $set: { ouraLastError: 'membership' } } : { $unset: { ouraLastError: '' } },
  );
}

// Best effort: end FitApp's access at Oura.
async function revokeAccess(user) {
  if (!user.ouraAccessToken && !user.ouraRefreshToken) return;
  try {
    const url = new URL(OURA_REVOKE_URL);
    url.searchParams.set('access_token', await ensureValidOuraToken(user));
    await fetch(url, { headers: { 'User-Agent': OURA_USER_AGENT }, signal: AbortSignal.timeout(5000) });
  } catch {
    // ignore: we clear our copy of the tokens either way
  }
}

module.exports = { buildAuthUrl, consumeState, exchangeCode, ensureValidOuraToken, setMembershipLapsed, revokeAccess };
