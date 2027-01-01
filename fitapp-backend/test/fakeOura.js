// A made-up Oura: replaces global.fetch, so no test can reach the real one. It follows the
// documented behaviour: refresh tokens work once, a day range leaves out its end date, and
// unknown paths, requests without a User-Agent and wrong client details are refused.
const DATA = '/v2/usercollection/';
const realFetch = global.fetch;

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

//   days     { 'YYYY-MM-DD': steps }
//   workouts [{ activity, source, intensity, start_datetime, end_datetime }]; `day` is worked out
//   heartRate [{ timestamp, bpm }]
//   personal the personal_info answer
//   answers  { 'daily_activity' | 'personal_info' | 'token' | ...: (request) => Response | undefined } to override one
function fakeOura({ days = {}, workouts = [], heartRate = [], personal = { id: 'made-up', age: 40, weight: 80, height: 1.8 }, answers = {}, pageSize = 100, delayMs = 0 } = {}) {
  const oura = {
    days, workouts, heartRate, personal, answers, calls: [], problems: [],
    refreshTokens: new Set(['ou-refresh']),
    accessTokens: new Set(['ou-access']),
    codes: new Set(['good-code']),
    issued: 0,
    of: (name) => oura.calls.filter((c) => c.name === name),
    refreshes: () => oura.of('token').filter((c) => c.body.get('grant_type') === 'refresh_token'),
  };
  const issue = () => {
    const n = ++oura.issued;
    oura.accessTokens.add(`ou-access-${n}`);
    oura.refreshTokens.add(`ou-refresh-${n}`);
    return json(200, { token_type: 'bearer', access_token: `ou-access-${n}`, refresh_token: `ou-refresh-${n}`, expires_in: 86400 });
  };

  function token(call) {
    const get = (k) => call.body.get(k);
    if (get('client_id') !== 'oura-client' || get('client_secret') !== 'oura-secret') return json(401, { error: 'invalid_client' });
    if (get('grant_type') === 'authorization_code') {
      if (!oura.codes.delete(get('code'))) return json(400, { error: 'invalid_grant' });
      return issue();
    }
    if (!oura.refreshTokens.delete(get('refresh_token'))) return json(400, { error: 'invalid_grant', error_description: 'Token already used or revoked' });
    return issue();
  }
  function dailyActivity({ url }) {
    const [start, end] = [url.searchParams.get('start_date'), url.searchParams.get('end_date')];
    if (!(start < end)) return json(400, { detail: 'Start time is greater than or equal to end time' });
    const found = Object.keys(oura.days).filter((d) => d >= start && d < end).sort();
    const from = Number(url.searchParams.get('next_token') || 0);
    const next = from + pageSize < found.length ? String(from + pageSize) : null;
    return json(200, { data: found.slice(from, from + pageSize).map((day) => ({ day, steps: oura.days[day] })), next_token: next });
  }
  // Oura files a workout under its own day, which runs from 4am to 4am.
  const ouraDay = (start) => new Date(Date.parse(`${start.slice(0, 19)}Z`) - 4 * 3600e3).toISOString().slice(0, 10);
  function workout({ url }) {
    const [start, end] = [url.searchParams.get('start_date'), url.searchParams.get('end_date')];
    const data = oura.workouts.map((w) => ({ id: 'made-up', day: ouraDay(w.start_datetime), ...w })).filter((w) => w.day >= start && w.day < end);
    return json(200, { data, next_token: null });
  }
  function heartrate({ url }) {
    const [start, end] = ['start_datetime', 'end_datetime'].map((k) => Date.parse(url.searchParams.get(k)));
    if (!(start < end)) return json(400, { detail: 'Bad range' });
    return json(200, { data: oura.heartRate.filter((h) => Date.parse(h.timestamp) >= start && Date.parse(h.timestamp) < end), next_token: null });
  }
  const routes = { daily_activity: dailyActivity, personal_info: () => json(200, oura.personal), workout, heartrate };

  global.fetch = async (input, opts = {}) => {
    const url = new URL(String(input));
    if (url.hostname === '127.0.0.1') return realFetch(input, opts);
    const headers = new Headers(opts.headers);
    const name = url.pathname === '/oauth/token' ? 'token' : url.pathname === '/oauth/revoke' ? 'revoke' : url.pathname.replace(DATA, '');
    const call = { name, url, method: opts.method || 'GET', userAgent: headers.get('User-Agent'), auth: headers.get('Authorization'), body: new URLSearchParams(String(opts.body || '')) };
    oura.calls.push(call);
    if (call.userAgent !== 'FitApp/1.0') { oura.problems.push(`${name}: User-Agent ${call.userAgent}`); return json(403, { detail: 'Forbidden' }); }
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    const override = oura.answers[name]?.(call);
    if (override) return override;
    if (url.hostname === 'api.ouraring.com') {
      if (name === 'token' && call.method === 'POST') return token(call);
      if (name === 'revoke' && call.method === 'POST') return json(oura.accessTokens.delete(url.searchParams.get('access_token')) ? 200 : 401, {});
      if (routes[name] && url.pathname.startsWith(DATA) && call.method === 'GET') {
        return oura.accessTokens.has(String(call.auth).replace('Bearer ', '')) ? routes[name](call) : json(401, { detail: 'Unauthorized' });
      }
    }
    oura.problems.push(`unexpected ${call.method} ${url.hostname}${url.pathname}`);
    return json(404, { detail: 'Not Found' });
  };
  return oura;
}

const restoreFetch = () => { global.fetch = realFetch; };

module.exports = { fakeOura, restoreFetch, json };
