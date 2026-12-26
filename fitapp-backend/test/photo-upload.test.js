// Challenge photos: the stored type comes from the file's content, never from the client.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { sign, startApp } = require('./helpers');
const { connectTestDb, resetTestDb, disconnectTestDb } = require('./db');
const Challenge = require('../models/Challenge');

const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]);
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const GIF = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1');
const WEBP = Buffer.from('RIFF\x1a\x00\x00\x00WEBPVP8L', 'latin1');
const HTML = Buffer.from('<!DOCTYPE html><script>alert(1)</script>');
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

let app;
let id;
let dir;
const startDir = process.cwd();
const stored = () => (fs.existsSync('uploads/challenges') ? fs.readdirSync('uploads/challenges') : []);

// Uploads go under the working directory: use a temporary one, without the folder.
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fitapp-photo-'));
  process.chdir(dir);
  await connectTestDb();
  app = await startApp();
});
after(async () => {
  await app.close();
  await disconnectTestDb();
  process.chdir(startDir);
  fs.rmSync(dir, { recursive: true });
});
beforeEach(async () => {
  await resetTestDb();
  fs.rmSync('uploads', { recursive: true, force: true });
  id = (await Challenge.create({ name: 'Photo', admin: 'alice' }))._id.toString();
});

const upload = async (data, name, type, method = 'POST') => {
  const form = new FormData();
  if (data) form.append('photo', new Blob([data], { type }), name);
  const res = await fetch(`${app.base}/api/challenge/${id}/photo`, {
    method, headers: { Authorization: `Bearer ${sign('alice')}` }, body: form,
  });
  return { status: res.status, json: await res.json() };
};

for (const [label, data, ext, type] of [
  ['JPG', JPG, '.jpg', 'image/jpeg'],
  ['PNG', PNG, '.png', 'image/png'],
  ['GIF', GIF, '.gif', 'image/gif'],
  ['WebP', WEBP, '.webp', 'image/webp'],
]) {
  test(`a ${label} is stored and served, even when the uploads folder does not exist yet`, async () => {
    assert.equal(fs.existsSync('uploads'), false);
    const { status, json } = await upload(data, `photo${ext}`, type);
    assert.equal(status, 200, JSON.stringify(json));
    assert.equal(path.extname(json.photo), ext);
    assert.equal((await Challenge.findById(id)).photo, json.photo);

    const res = await fetch(app.base + json.photo);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), type);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), data);
  });
}

test('a wrong name or label is replaced by the real type', async () => {
  for (const [name, type] of [['photo.html', 'image/png'], ['IMG_1.HEIC', 'image/heic'], ['photo', 'application/octet-stream']]) {
    const { status, json } = await upload(PNG, name, type, 'PUT');
    assert.equal(status, 200);
    assert.match(json.photo, /^\/uploads\/challenges\/challenge-\d+-\d+\.png$/);
  }
});

test('files that are not images are refused, whatever they claim to be', async () => {
  for (const [data, name, type] of [
    [HTML, 'photo.png', 'image/png'],
    [HTML, 'photo.html', 'image/png'],
    [SVG, 'photo.svg', 'image/svg+xml'],
    [Buffer.alloc(0), 'photo.png', 'image/png'],
  ]) {
    const { status, json } = await upload(data, name, type);
    assert.equal(status, 400, name);
    assert.match(json.error, /not a JPG, PNG, GIF or WebP/);
  }
  assert.deepEqual(stored(), []);
  assert.equal((await Challenge.findById(id)).photo, undefined);
});

test('a missing or oversized file is refused', async () => {
  assert.equal((await upload(null)).status, 400);
  const big = await upload(Buffer.concat([JPG, Buffer.alloc(5 * 1024 * 1024)]), 'a.jpg', 'image/jpeg');
  assert.equal(big.status, 400);
  assert.match(big.json.error, /too large/);
  assert.deepEqual(stored(), []);
});

test('files stored before this check still open, but cannot run as a page', async () => {
  fs.mkdirSync('uploads/challenges', { recursive: true });
  fs.writeFileSync('uploads/challenges/old.JPG', JPG);
  fs.writeFileSync('uploads/challenges/old.html', HTML);
  const photo = await fetch(`${app.base}/uploads/challenges/old.JPG`);
  assert.equal(photo.status, 200);
  assert.equal(photo.headers.get('content-type'), 'image/jpeg');
  const page = await fetch(`${app.base}/uploads/challenges/old.html`);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'; sandbox/);
});
