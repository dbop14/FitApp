// Shared test setup: deterministic env, an in-process server, and JWT helpers.
process.env.JWT_SECRET = 'test-secret-not-a-placeholder';
process.env.ADMIN_GOOGLE_IDS = 'admin-google-id';
process.env.BOT_PASSWORD = 'bot-secret-for-tests';
// Made up: encrypts the tokens of test Users (see utils/tokenEncryption.js).
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 'test key').toString('base64');
// Read once when routes/auth.js loads. Without them /api/auth/google answers 500.
process.env.GOOGLE_CLIENT_ID = 'test-client';
process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
process.env.NODE_ENV = 'test';
// Never talk to the real dev Synapse from tests (challenge creation makes rooms).
process.env.MATRIX_HOMESERVER_URL = 'http://127.0.0.1:9';

// The app logs heavily; keep test output readable (set TEST_LOGS=1 to see it).
if (!process.env.TEST_LOGS) {
  for (const level of ['log', 'info', 'warn', 'error']) console[level] = () => {};
}

const jwt = require('jsonwebtoken');

function sign(googleId, opts = {}) {
  const { iat, ...rest } = opts;
  const payload = { googleId, name: 'Test' };
  if (iat) payload.iat = iat;
  return jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '7d', ...rest });
}

async function startApp() {
  const app = require('../index.js');
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((r) => server.close(r)) };
}

module.exports = { sign, startApp };
