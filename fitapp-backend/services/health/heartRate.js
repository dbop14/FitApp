// The max-heart-rate rule (config/scoringV2.js): moderate and vigorous minutes from
// heart-rate samples. Shared by the sources whose workouts come without heart-rate zones.

function effectiveMaxHr(maxHr, config) {
  const n = Number(maxHr);
  return n >= config.MIN_MAX_HR && n <= config.MAX_MAX_HR ? n : config.DEFAULT_MAX_HR;
}

function zoneOf(bpm, maxHr, config) {
  if (bpm >= maxHr * config.VIGOROUS_PCT_MAX_HR) return 'vigorous';
  if (bpm >= maxHr * config.MODERATE_PCT_MAX_HR) return 'moderate';
  return null;
}

// `samples`: [{ t: epoch ms, bpm }] sorted by time. Each sample's zone holds until the next
// sample (or the session end), with long gaps (lost signal) counted only up to
// HR_SAMPLE_MAX_GAP_SECONDS.
function zoneMinutesFromSamples(samples, startIso, endIso, maxHr, config) {
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  const inside = samples.filter((s) => s.t >= start && s.t < end);
  const secs = { moderate: 0, vigorous: 0 };
  for (let i = 0; i < inside.length; i++) {
    const next = i + 1 < inside.length ? inside[i + 1].t : end;
    const gap = Math.min((next - inside[i].t) / 1000, config.HR_SAMPLE_MAX_GAP_SECONDS);
    const zone = zoneOf(inside[i].bpm, maxHr, config);
    if (zone) secs[zone] += gap;
  }
  return { moderateMinutes: Math.round(secs.moderate / 60), vigorousMinutes: Math.round(secs.vigorous / 60) };
}

module.exports = { effectiveMaxHr, zoneOf, zoneMinutesFromSamples };
