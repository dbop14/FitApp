// Challenges are private (ADR-0004), so their Matrix rooms must be too. A stand-in
// Matrix server records the room the backend asks for.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { sign, startApp } = require('./helpers');
const { connectTestDb, disconnectTestDb, daysFromToday, ymd } = require('./db');
const Challenge = require('../models/Challenge');
const User = require('../models/User');

let app;
let matrix;
const rooms = [];

before(async () => {
  matrix = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const reply = (status, json) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(json)); };
      if (req.url.endsWith('/login')) return reply(200, { access_token: 'token', user_id: '@bot:test', device_id: 'd' });
      if (req.url.endsWith('/createRoom')) { rooms.push(JSON.parse(body)); return reply(200, { room_id: '!room:test' }); }
      return reply(404, { errcode: 'M_NOT_FOUND', error: 'Not found' });
    });
  });
  await new Promise((resolve) => matrix.listen(0, '127.0.0.1', resolve));
  process.env.MATRIX_HOMESERVER_URL = `http://127.0.0.1:${matrix.address().port}`;
  await connectTestDb();
  app = await startApp();
});
after(async () => { await app.close(); matrix.closeAllConnections(); matrix.close(); await disconnectTestDb(); });

test("a new Challenge's Matrix room is invite-only and not listed", async () => {
  await User.create({ googleId: 'alice', name: 'Alice', email: 'alice@example.com' });
  const res = await fetch(`${app.base}/api/challenge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sign('alice')}` },
    body: JSON.stringify({ name: 'Winter', startDate: `${ymd(daysFromToday(1))}T00:00:00`, endDate: `${ymd(daysFromToday(30))}T00:00:00`, stepGoal: 10000, weighInDay: 'monday', challengeCode: 'FIT11111' }),
  });
  assert.equal(res.status, 200);
  assert.equal((await Challenge.findOne({ name: 'Winter' })).matrixRoomId, '!room:test');
  assert.equal(rooms.length, 1);
  assert.equal(rooms[0].preset, 'private_chat');
  assert.equal(rooms[0].visibility, 'private');
  assert.equal(rooms[0].topic, `Fitness challenge: 10000 steps daily goal. Duration: ${ymd(daysFromToday(1))} to ${ymd(daysFromToday(30))}`);
});
