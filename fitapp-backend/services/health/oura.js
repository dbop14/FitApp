// Oura API v2 adapter (https://cloud.ouraring.com/v2/docs). Returns normalized data in the
// same shape as the WHOOP and Google Health adapters, and stores no health data itself.
//
//   getDailySteps(user, startYmd, endYmd)  -> [{ date, steps|null }]  (end inclusive)
//
// Steps: Oura's day runs from 4am to 4am and can't be split at midnight, so its total is
// used for the day Oura gives it. A day Oura doesn't return is null (no data), not 0.
//
// Weight (#48) and workouts (#50) aren't read yet.

const { OURA_API_BASE, OURA_USER_AGENT } = require('../../config/healthSources');
const { ensureValidOuraToken, setMembershipLapsed } = require('../../utils/ouraAuth');
const { dayNumber, fromDayNumber } = require('../scoring/scoreChallengeV2');

const MAX_PAGES = 40;

class OuraError extends Error {
  constructor(message, { status, code } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function request(token, path, query = {}) {
  const url = new URL(`${OURA_API_BASE}/${path}`);
  Object.entries(query).forEach(([k, v]) => v && url.searchParams.set(k, v));
  return fetch(url, { headers: { Authorization: `Bearer ${token}`, 'User-Agent': OURA_USER_AGENT } });
}

async function call(user, path, query) {
  const token = await ensureValidOuraToken(user);
  let res = await request(token, path, query);
  // The User may have ended access at Oura. Refreshing tells: it fails, and asks to reconnect.
  if (res.status === 401) res = await request(await ensureValidOuraToken(user, { rejected: token }), path, query);
  if (res.status === 403) {
    await setMembershipLapsed(user, true);
    throw new OuraError(`Oura GET ${path} -> 403`, { status: 403, code: 'membership' });
  }
  if (!res.ok) throw new OuraError(`Oura GET ${path} -> ${res.status}`, { status: res.status, code: `http_${res.status}` });
  await setMembershipLapsed(user, false);
  return res.json();
}

async function listAll(user, path, query) {
  const out = [];
  let nextToken;
  for (let page = 0; page < MAX_PAGES; page++) {
    const json = await call(user, path, { ...query, next_token: nextToken });
    out.push(...(json.data || []));
    nextToken = json.next_token;
    if (!nextToken) break;
  }
  return out;
}

// --- Steps -------------------------------------------------------------------

async function getDailySteps(user, startYmd, endYmd) {
  const records = await listAll(user, 'daily_activity', {
    // A day extra each side: Oura may leave out the end date itself.
    start_date: fromDayNumber(dayNumber(startYmd) - 1),
    end_date: fromDayNumber(dayNumber(endYmd) + 1),
    fields: 'day,steps',
  });
  return parseDailySteps(records, startYmd, endYmd);
}

function parseDailySteps(records, startYmd, endYmd) {
  const byDate = new Map(records.filter((r) => Number.isFinite(r.steps)).map((r) => [r.day, r.steps]));
  const days = [];
  for (let n = dayNumber(startYmd); n <= dayNumber(endYmd); n++) {
    const date = fromDayNumber(n);
    days.push({ date, steps: byDate.get(date) ?? null });
  }
  return days;
}

// --- Not read yet ------------------------------------------------------------

const getWeights = async () => [];
const getWorkouts = async () => null; // null: unknown, so stored activity stays as it is

// --- Connect-time check --------------------------------------------------------

// Oura lets a User switch off single permissions, and doesn't document a way to see which.
// So read a little with each of the four, and keep none of it.
// -> null when all work, or 'membership', 'scopes' or 'http_<status>'.
async function accessProblem(token, todayYmd) {
  const day = { start_date: todayYmd, end_date: todayYmd };
  const statuses = await Promise.all([
    request(token, 'daily_activity', { ...day, fields: 'day' }),
    request(token, 'workout', { ...day, fields: 'day' }),
    request(token, 'heartrate', { latest: 'true', fields: 'timestamp' }),
    request(token, 'personal_info'),
  ].map(async (pending) => {
    const res = await pending;
    await res.body?.cancel();
    return res.status;
  }));
  const failed = statuses.filter((s) => s < 200 || s > 299);
  if (!failed.length) return null;
  const other = failed.find((s) => s !== 401 && s !== 403);
  if (other) return `http_${other}`;
  // A lapsed Oura Membership blocks all measurements, a declined permission only its own.
  return statuses.slice(0, 3).every((s) => s === 403) ? 'membership' : 'scopes';
}

module.exports = {
  name: 'oura',
  getDailySteps,
  getWeights,
  getWorkouts,
  accessProblem,
  // exported for tests
  parseDailySteps,
};
