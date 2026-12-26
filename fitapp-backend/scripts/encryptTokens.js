// Encrypts the access and refresh tokens that were stored before #43. Tokens saved since
// then are encrypted already.
//
//   node scripts/encryptTokens.js            count them, change nothing
//   node scripts/encryptTokens.js --apply    encrypt them
//
// Needs the backend's TOKEN_ENCRYPTION_KEY. Back up MongoDB first. Safe to run twice, and
// while the app is running: a token refreshed meanwhile is left alone.
const mongoose = require('mongoose');
const User = require('../models/User');
const { decryptToken, isEncrypted, tokenKeyProblem } = require('../utils/tokenEncryption');

async function encryptTokens({ apply = false, log = console.log } = {}) {
  if (tokenKeyProblem()) throw new Error(tokenKeyProblem());
  const counts = { users: 0, plain: 0, encrypted: 0, unreadable: 0 };
  const stored = User.collection.find({}, { projection: Object.fromEntries(User.TOKEN_FIELDS.map((f) => [f, 1])) });
  for await (const user of stored) {
    counts.unreadable += User.TOKEN_FIELDS.filter((f) => isEncrypted(user[f]) && decryptToken(user[f], f) === undefined).length;
    const plain = User.plainTokenFields(user).length;
    if (!plain) continue;
    counts.users++;
    counts.plain += plain;
    if (apply) counts.encrypted += await User.encryptPlainTokens(user);
  }

  log(`${counts.plain} token(s) of ${counts.users} User(s) are not encrypted.`);
  if (counts.unreadable) log(`${counts.unreadable} encrypted token(s) can't be decrypted with this key: those Users have to reconnect.`);
  if (apply) {
    log(`Encrypted ${counts.encrypted}.`);
    if (counts.encrypted < counts.plain) log(`${counts.plain - counts.encrypted} changed meanwhile and were left alone. Run this again to check them.`);
  } else {
    log('Dry run: nothing was changed. Add --apply to encrypt them.');
  }
  return counts;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((a) => a !== '--apply')) {
    console.error('Usage: node scripts/encryptTokens.js [--apply]');
    process.exit(2);
  }
  await mongoose.connect(process.env.MONGO_URI || 'mongodb://mongoosedb:27017/fitapp');
  try {
    await encryptTokens({ apply: args.includes('--apply') });
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('❌ encryptTokens failed:', err.message);
    process.exit(1);
  });
}

module.exports = encryptTokens;
