// Health data source settings. Names of env vars only; values come from the environment.

const GOOGLE_HEALTH_API_BASE = 'https://health.googleapis.com/v4';

// Read-only, and no sleep: Points v2 does not score sleep.
const GOOGLE_HEALTH_SCOPES = [
  'https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly', // steps, exercise, active zone minutes
  'https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly', // weight, heart rate
];

// Google Health exerciseType values that count as strength sessions.
const GOOGLE_HEALTH_STRENGTH_TYPES = new Set([
  'STRENGTH_TRAINING',
  'FUNCTIONAL_STRENGTH_TRAINING',
  'WEIGHTLIFTING',
  'WEIGHTS',
  'WEIGHT_MACHINES',
  'FREE_WEIGHTS',
  'POWERLIFTING',
  'BODY_WEIGHT',
  'CALISTHENICS',
  'RESISTANCE_BANDS',
  'CROSSFIT',
  'CORE_TRAINING',
  'TRX',
]);

// How many days a normal sync and a post-connect backfill pull.
const SYNC_DAYS = 2;
const CONNECT_BACKFILL_DAYS = 30;

function isGoogleHealthEnabled() {
  return String(process.env.GOOGLE_HEALTH_ENABLED || '').toLowerCase() === 'true';
}

// The health connection may use its own OAuth client, or reuse the sign-in client.
function googleHealthClient() {
  return {
    clientId: process.env.GOOGLE_HEALTH_CLIENT_ID || process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_HEALTH_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET,
    redirectUri: process.env.GOOGLE_HEALTH_REDIRECT_URI
      || (process.env.GOOGLE_REDIRECT_URI || '').replace('/api/auth/google/callback', '/api/auth/google-health/callback'),
  };
}

// --- WHOOP (behind WHOOP_ENABLED) ---------------------------------------------

const WHOOP_API_BASE = 'https://api.prod.whoop.com/developer';
const WHOOP_AUTH_URL = 'https://api.prod.whoop.com/oauth/oauth2/auth';
const WHOOP_TOKEN_URL = 'https://api.prod.whoop.com/oauth/oauth2/token';

// No read:sleep or read:recovery: Points v2 does not score sleep. `offline` is
// not a data scope; WHOOP only issues a refresh token when it is requested.
const WHOOP_DATA_SCOPES = ['read:cycles', 'read:workout', 'read:body_measurement', 'read:profile'];
const WHOOP_SCOPES = [...WHOOP_DATA_SCOPES, 'offline'];

// WHOOP sport_name -> category. Names are matched lowercased with '-'/'_' as
// spaces. 'strength' sessions of 20+ minutes count as strength sessions.
// 'excluded' activities (not exercise) earn no Effort Points even though WHOOP
// records heart-rate zones for them. Anything unlisted is 'cardio'. Oura uses this list too
// (ouraActivityCategory), so a change here also changes how its workouts score.
const WHOOP_SPORT_CATEGORIES = Object.freeze({
  weightlifting: 'strength',
  powerlifting: 'strength',
  'strength trainer': 'strength',
  'functional fitness': 'strength',
  crossfit: 'strength',
  'box fitness': 'cardio',
  gymnastics: 'strength',
  'rock climbing': 'strength',
  barre: 'strength',
  pilates: 'strength',
  meditation: 'excluded',
  'high stress work': 'excluded',
  parenting: 'excluded',
  gaming: 'excluded',
  babywearing: 'excluded',
  toddlerwearing: 'excluded',
  'stage performance': 'excluded',
  'watching sports': 'excluded',
  'commuting': 'excluded',
  'manual labor': 'excluded',
  'motor racing': 'excluded',
  sauna: 'excluded',
  'ice bath': 'excluded',
  stretching: 'excluded',
  yoga: 'cardio',
});

function whoopSportCategory(sportName) {
  const key = String(sportName || '').toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return WHOOP_SPORT_CATEGORIES[key] || 'cardio';
}

function isWhoopEnabled() {
  return String(process.env.WHOOP_ENABLED || '').toLowerCase() === 'true';
}

function whoopClient() {
  return {
    clientId: process.env.WHOOP_CLIENT_ID,
    clientSecret: process.env.WHOOP_CLIENT_SECRET,
    redirectUri: process.env.WHOOP_REDIRECT_URI
      || (process.env.GOOGLE_REDIRECT_URI || '').replace('/api/auth/google/callback', '/api/auth/whoop/callback'),
  };
}

// --- Oura (behind OURA_ENABLED) -----------------------------------------------
// https://cloud.ouraring.com/docs/authentication. Compare these URLs with the ones Oura
// shows for the registered app: its servers also list a newer set under /v2/oauth.

const OURA_API_BASE = 'https://api.ouraring.com/v2/usercollection';
const OURA_AUTH_URL = 'https://cloud.ouraring.com/oauth/authorize';
const OURA_TOKEN_URL = 'https://api.ouraring.com/oauth/token';
const OURA_REVOKE_URL = 'https://api.ouraring.com/oauth/revoke';
// Always send these: with no scope, Oura asks the User for everything. `daily` also opens
// sleep and readiness, which FitApp never reads.
const OURA_SCOPES = ['personal', 'daily', 'workout', 'heartrate'];
// Oura may refuse requests without one. Names the app only, no contact details.
const OURA_USER_AGENT = 'FitApp/1.0';

function isOuraEnabled() {
  return String(process.env.OURA_ENABLED || '').toLowerCase() === 'true';
}

// Oura activity -> category, as for WHOOP. Oura doesn't publish its names, which look like
// `strengthTraining`: these were seen in the ring test (#49), the rest follow WHOOP's list.
const OURA_ACTIVITY_CATEGORIES = Object.freeze({
  strengthTraining: 'strength',
  houseWork: 'excluded',
});
// Compared by letters only: `iceBath` is WHOOP's `ice bath`, and `crossFit` its `crossfit`.
const lettersOf = (name) => String(name || '').toLowerCase().replace(/[^a-z]/g, '');
const CATEGORY_BY_LETTERS = new Map(
  Object.entries({ ...WHOOP_SPORT_CATEGORIES, ...OURA_ACTIVITY_CATEGORIES }).map(([name, category]) => [lettersOf(name), category]),
);
const ouraActivityCategory = (activity) => CATEGORY_BY_LETTERS.get(lettersOf(activity)) || 'cardio';

function ouraClient() {
  return {
    clientId: process.env.OURA_CLIENT_ID,
    clientSecret: process.env.OURA_CLIENT_SECRET,
    redirectUri: process.env.OURA_REDIRECT_URI
      || (process.env.GOOGLE_REDIRECT_URI || '').replace('/api/auth/google/callback', '/api/auth/oura/callback'),
  };
}

module.exports = {
  OURA_API_BASE,
  OURA_AUTH_URL,
  OURA_TOKEN_URL,
  OURA_REVOKE_URL,
  OURA_SCOPES,
  OURA_USER_AGENT,
  isOuraEnabled,
  ouraActivityCategory,
  ouraClient,
  WHOOP_API_BASE,
  WHOOP_AUTH_URL,
  WHOOP_TOKEN_URL,
  WHOOP_DATA_SCOPES,
  WHOOP_SCOPES,
  WHOOP_SPORT_CATEGORIES,
  whoopSportCategory,
  isWhoopEnabled,
  whoopClient,
  GOOGLE_HEALTH_API_BASE,
  GOOGLE_HEALTH_SCOPES,
  GOOGLE_HEALTH_STRENGTH_TYPES,
  SYNC_DAYS,
  CONNECT_BACKFILL_DAYS,
  isGoogleHealthEnabled,
  googleHealthClient,
};
