// Oura API v2 adapter (https://cloud.ouraring.com/v2/docs). Returns normalized data and
// never writes health data to the database. Same interface as whoop.js; all ranges include
// their last day.
//
// Steps: Oura's daily total, on the day Oura gives it. That day runs from 4am to 4am and
// can't be split at midnight, so this is the one exception to calendar days in APP_TIMEZONE.
// A day Oura doesn't return is missing data (null), not 0 steps.
//
// Effort: heart rate only (decided in #49). Oura's intensity label is ignored: it says
// `moderate` whatever the heart rate was.

const SCORING_V2 = require('../../config/scoringV2');
const { OURA_API_BASE, ouraActivityCategory } = require('../../config/healthSources');
const { OuraError, ouraRequest, ensureValidOuraToken } = require('../../utils/ouraAuth');
const { effectiveMaxHr, zoneMinutesFromSamples } = require('./heartRate');
const { effortPointsForWorkout, dayNumber, fromDayNumber } = require('../scoring/scoreChallengeV2');

const MAX_PAGES = 40;
const dayAfter = (ymd) => fromDayNumber(dayNumber(ymd) + 1);
const dayBefore = (ymd) => fromDayNumber(dayNumber(ymd) - 1);

// Oura answers 403 both for a missing permission and for a lapsed Membership. Its `detail`
// may say which. `needsNoPermission`: then only the Membership is left.
function kindOfRefusal(status, json, needsNoPermission) {
  if (status === 401) return 'unauthorized';
  if (status !== 403) return 'temporary';
  const text = JSON.stringify([json?.title, json?.detail]);
  const permission = /scope|permission/i.test(text);
  const membership = /subscription|membership/i.test(text);
  if (permission !== membership) return permission ? 'permission' : 'membership';
  return needsNoPermission ? 'membership' : 'refused';
}

async function get(token, path, query = {}, { needsNoPermission = false } = {}) {
  const { status, ok, json } = await ouraRequest(path, `${OURA_API_BASE}/${path}?${new URLSearchParams(query)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!ok) throw new OuraError(`Oura ${path} -> ${status}`, kindOfRefusal(status, json, needsNoPermission));
  if (!json) throw new OuraError(`Oura ${path} -> ${status} without JSON`, 'temporary');
  return json;
}

// For syncs. Oura can end an access token before it expires, so one it refuses is refreshed once.
async function read(user, path, query) {
  const token = await ensureValidOuraToken(user);
  try {
    return await get(token, path, query);
  } catch (err) {
    if (err.kind !== 'unauthorized') throw err;
    return get(await ensureValidOuraToken(user, { rejected: token }), path, query);
  }
}

async function readAll(user, path, query) {
  const out = [];
  let nextToken;
  for (let page = 0; page < MAX_PAGES; page++) {
    const json = await read(user, path, { ...query, ...(nextToken && { next_token: nextToken }) });
    out.push(...(json.data || []));
    nextToken = json.next_token;
    if (!nextToken) break;
  }
  return out;
}

// Oura leaves out the end date itself, so ask for one day more.
const dateRange = (startYmd, endYmd) => ({ start_date: startYmd, end_date: dayAfter(endYmd) });

async function getDailySteps(user, startYmd, endYmd) {
  const records = await readAll(user, 'daily_activity', { ...dateRange(startYmd, endYmd), fields: 'day,steps' });
  const stepsOn = new Map(records.filter((r) => Number.isFinite(r.steps)).map((r) => [r.day, r.steps]));
  const days = [];
  for (let day = startYmd; day <= endYmd; day = dayAfter(day)) days.push({ date: day, steps: stepsOn.get(day) ?? null });
  return days;
}

// Without the `personal` permission Oura still sends the profile, but with only an id.
function withPermission(info) {
  if (!['age', 'weight', 'height', 'biological_sex'].some((key) => key in info)) throw new OuraError('Oura personal_info -> only an id', 'permission');
  return info;
}

// Oura has one weight, in the profile, without a date. So like WHOOP's it is a reading for the
// last synced day, marked `undated`: syncHealthHistory stores it only when it has changed.
// Nothing else of the profile is kept, and none of it is logged. Throws when the read fails:
// syncHealthHistory then goes on without a weight.
//
// Oura's documentation doesn't give the unit. Kilograms is an assumption, because its other
// measurements are metric.
const KG_PER_LB = 0.45359237;
async function getWeights(user, startYmd, endYmd) {
  const { weight } = withPermission(await read(user, 'personal_info'));
  if (!(weight > 0)) return []; // not filled in
  return [{ date: endYmd, time: new Date().toISOString(), weightLbs: Math.round((weight / KG_PER_LB) * 10) / 10, undated: true }];
}

async function getHeartRate(user, start, end) {
  const range = { start_datetime: new Date(start).toISOString(), end_datetime: new Date(end).toISOString() };
  return (await readAll(user, 'heartrate', range))
    .map((h) => ({ t: Date.parse(h.timestamp), bpm: h.bpm }))
    .filter((h) => Number.isFinite(h.t) && h.bpm > 0)
    .sort((a, b) => a.t - b.t);
}

// Throws when a heart-rate read fails: scoring without it would replace Effort already
// stored with 0. syncHealthHistory then goes on without workouts.
async function getWorkouts(user, startYmd, endYmd, config = SCORING_V2) {
  // Oura files a workout before 4am under the day before, so ask for one day more.
  const records = await readAll(user, 'workout', dateRange(dayBefore(startYmd), endYmd));
  const maxHr = effectiveMaxHr(user.maxHeartRate, config);
  const out = [];
  for (const w of records) {
    const { start_datetime: start, end_datetime: end } = w;
    if (!start || !end) continue;
    const date = start.slice(0, 10); // the start has the wearer's own UTC offset. Not `day`, see above.
    if (date < startYmd || date > endYmd) continue;
    const minutes = (Date.parse(end) - Date.parse(start)) / 60000;
    const category = ouraActivityCategory(w.activity);
    const samples = category !== 'excluded' && minutes >= config.MIN_WORKOUT_MINUTES ? await getHeartRate(user, start, end) : [];
    const zones = zoneMinutesFromSamples(samples, start, end, maxHr, config, { bridgeSeconds: config.OURA_HR_BRIDGE_SECONDS });
    const durationMinutes = Math.round(minutes);
    out.push({
      date,
      start,
      end,
      type: w.activity,
      category,
      durationMinutes,
      ...zones,
      effortPoints: effortPointsForWorkout({ start, end, ...zones }, config),
      isStrength: category === 'strength' && w.source !== 'manual' && durationMinutes >= config.STRENGTH_MIN_MINUTES,
    });
  }
  return out.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}

// --- Connect-time check --------------------------------------------------------------

// Oura doesn't reliably say which permissions the User allowed, so try each with a small
// read and drop the answer. Throws an OuraError; `missing` lists the permissions it is about.
async function checkAccess(token, todayYmd, now = new Date()) {
  const dates = dateRange(todayYmd, todayYmd);
  const reads = {
    personal: async () => withPermission(await get(token, 'personal_info', {}, { needsNoPermission: true })),
    daily: () => get(token, 'daily_activity', { ...dates, fields: 'day' }),
    workout: () => get(token, 'workout', dates),
    heartrate: () => get(token, 'heartrate', {
      start_datetime: new Date(now.getTime() - 5 * 60 * 1000).toISOString(), end_datetime: now.toISOString(),
    }),
  };
  const failures = (await Promise.all(Object.entries(reads).map(([scope, attempt]) => (
    attempt().then(() => null, (err) => ({ scope, err }))
  )))).filter(Boolean);
  // What Oura said clearly comes before what it didn't.
  for (const kind of ['permission', 'membership', 'refused', 'unauthorized', 'temporary']) {
    const found = failures.filter((f) => f.err.kind === kind);
    if (found.length) throw Object.assign(found[0].err, { missing: found.map((f) => f.scope) });
  }
  if (failures.length) throw failures[0].err;
}

module.exports = { name: 'oura', getDailySteps, getWeights, getWorkouts, checkAccess };
