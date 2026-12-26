// Runs the script as a command against a stand-in Matrix server that keeps each room's
// join rule and directory listing.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { execFile } = require('node:child_process');

let server;
let rooms;
let broken; // a room whose changes the server refuses

const reply = (res, status, json) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(json)); };
const handle = (req, res, body) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  if (url.endsWith('/login')) return reply(res, 200, { access_token: 'token', user_id: '@bot:test', device_id: 'd' });
  if (url.endsWith('/joined_rooms')) return reply(res, 200, { joined_rooms: Object.keys(rooms) });
  const id = Object.keys(rooms).find((roomId) => url.includes(roomId));
  if (!id) return reply(res, 404, { errcode: 'M_NOT_FOUND', error: 'Not found' });
  const room = rooms[id];
  if (req.method === 'PUT' && id === broken) return reply(res, 403, { errcode: 'M_FORBIDDEN', error: 'Not allowed' });
  if (url.includes('/directory/list/room/')) {
    if (req.method === 'PUT') { room.visibility = JSON.parse(body).visibility; return reply(res, 200, {}); }
    return reply(res, 200, { visibility: room.visibility });
  }
  if (url.includes('/state/m.room.join_rules')) {
    if (req.method === 'PUT') { room.join_rule = JSON.parse(body).join_rule; return reply(res, 200, { event_id: '$1' }); }
    return reply(res, 200, { join_rule: room.join_rule });
  }
  if (url.includes('/state/m.room.name') && room.name) return reply(res, 200, { name: room.name });
  return reply(res, 404, { errcode: 'M_NOT_FOUND', error: 'Not found' });
};

before(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => handle(req, res, body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
});
after(() => { server.closeAllConnections(); server.close(); });
beforeEach(() => {
  broken = null;
  rooms = {
    '!winter:test': { name: 'Winter - Fitness Challenge', join_rule: 'public', visibility: 'public' },
    '!spring:test': { name: 'Spring - Fitness Challenge', join_rule: 'invite', visibility: 'private' },
    '!family:test': { name: 'Family chat', join_rule: 'public', visibility: 'public' },
    '!unnamed:test': { join_rule: 'public', visibility: 'public' },
  };
});

const run = (...args) => new Promise((resolve) => {
  const env = { ...process.env, MATRIX_HOMESERVER_URL: `http://127.0.0.1:${server.address().port}`, BOT_PASSWORD: 'secret' };
  execFile(process.execPath, [path.join(__dirname, '..', 'make-rooms-private.js'), ...args], { env, timeout: 30000 },
    (err, stdout, stderr) => resolve({ code: err ? err.code : 0, output: stdout + stderr }));
});

test('without --apply it lists the public Challenge rooms and changes nothing', async () => {
  const beforeRun = structuredClone(rooms);
  const { code, output } = await run();
  assert.equal(code, 0, output);
  assert.match(output, /Winter - Fitness Challenge/);
  assert.doesNotMatch(output, /Spring|Family/);
  assert.deepEqual(rooms, beforeRun);
});

test('--apply makes the Challenge rooms invite-only and unlisted, and leaves other rooms alone', async () => {
  const { code, output } = await run('--apply');
  assert.equal(code, 0, output);
  assert.deepEqual(rooms, {
    '!winter:test': { name: 'Winter - Fitness Challenge', join_rule: 'invite', visibility: 'private' },
    '!spring:test': { name: 'Spring - Fitness Challenge', join_rule: 'invite', visibility: 'private' },
    '!family:test': { name: 'Family chat', join_rule: 'public', visibility: 'public' },
    '!unnamed:test': { join_rule: 'public', visibility: 'public' },
  });
});

test('a room that cannot be changed is reported, and the rest are still closed', async () => {
  rooms = { '!autumn:test': { name: 'Autumn - Fitness Challenge', join_rule: 'public', visibility: 'public' }, ...rooms };
  broken = '!autumn:test';
  const { code, output } = await run('--apply');
  assert.equal(code, 1);
  assert.match(output, /Autumn - Fitness Challenge.*failed/i);
  assert.equal(rooms['!winter:test'].join_rule, 'invite');
  assert.equal(rooms['!winter:test'].visibility, 'private');
});
