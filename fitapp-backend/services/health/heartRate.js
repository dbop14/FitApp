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
// `bridgeSeconds`: gaps up to this long count in full if the samples on both sides are in a
// zone. Past the usual limit they count in the lower of the two.
function zoneMinutesFromSamples(samples, startIso, endIso, maxHr, config, { bridgeSeconds = 0 } = {}) {
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  const inside = samples.filter((s) => s.t >= start && s.t < end);
  const secs = { moderate: 0, vigorous: 0 };
  for (let i = 0; i < inside.length; i++) {
    const nextSample = inside[i + 1];
    const gap = ((nextSample ? nextSample.t : end) - inside[i].t) / 1000;
    const counted = Math.min(gap, config.HR_SAMPLE_MAX_GAP_SECONDS);
    const zone = zoneOf(inside[i].bpm, maxHr, config);
    if (!zone) continue;
    secs[zone] += counted;
    const nextZone = nextSample && zoneOf(nextSample.bpm, maxHr, config);
    if (nextZone && gap <= bridgeSeconds) secs[zone === nextZone ? zone : 'moderate'] += gap - counted;
  }
  return { moderateMinutes: Math.round(secs.moderate / 60), vigorousMinutes: Math.round(secs.vigorous / 60) };
}

module.exports = { effectiveMaxHr, zoneOf, zoneMinutesFromSamples };
