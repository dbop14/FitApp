// Encrypts the access and refresh tokens of connected sources before they are stored
// (AES-256-GCM, key from TOKEN_ENCRYPTION_KEY). models/User.js applies it, so no other
// code has to. Neither tokens nor the key may appear in a log or error message.
const crypto = require('crypto');

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const PREFIX = 'enc:v1:'; // then base64 of IV + tag + ciphertext

const HOW_TO = 'Create one with `openssl rand -base64 32`, set it in the backend\'s environment and keep a copy away from the database and its backups (see production/README.md).';

function readKey() {
  const value = (process.env.TOKEN_ENCRYPTION_KEY || '').trim();
  if (!value) return { problem: `TOKEN_ENCRYPTION_KEY is not set. ${HOW_TO}` };
  if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) return { problem: `TOKEN_ENCRYPTION_KEY must be 32 bytes in base64 (44 characters). ${HOW_TO}` };
  return { key: Buffer.from(value, 'base64') };
}

// What is wrong with the key, or null when it is usable.
const tokenKeyProblem = () => readKey().problem || null;

function getKey() {
  const { key, problem } = readKey();
  if (problem) throw new Error(problem);
  return key;
}

const isEncrypted = (value) => typeof value === 'string' && /^enc:v\d+:/.test(value);

// `field` is part of the encryption: a value moved to another field can't be decrypted.
// An encrypted value is returned as it is, so nothing is encrypted twice.
function encryptToken(value, field) {
  if (typeof value !== 'string' || !value || isEncrypted(value)) return value;
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, getKey(), iv);
  cipher.setAAD(Buffer.from(field));
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

let warned = false;

// A value stored before encryption is returned as it is. One this key can't decrypt
// gives undefined, as if the source was never connected, so the User is asked to reconnect.
// Without a key it throws even for a plain one: a script would refresh it at the source
// and then be unable to save the new one.
function decryptToken(value, field) {
  if (!value) return value;
  const key = getKey();
  if (!isEncrypted(value)) return value;
  try {
    if (!value.startsWith(PREFIX)) throw new Error('unknown version');
    const stored = Buffer.from(value.slice(PREFIX.length), 'base64');
    const decipher = crypto.createDecipheriv(ALGORITHM, key, stored.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(field));
    decipher.setAuthTag(stored.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return decipher.update(stored.subarray(IV_BYTES + TAG_BYTES), undefined, 'utf8') + decipher.final('utf8');
  } catch {
    if (!warned) console.warn('⚠️ A stored connection token can\'t be decrypted. Has TOKEN_ENCRYPTION_KEY changed? Those Users have to reconnect.');
    warned = true;
    return undefined;
  }
}

module.exports = { encryptToken, decryptToken, isEncrypted, tokenKeyProblem };
