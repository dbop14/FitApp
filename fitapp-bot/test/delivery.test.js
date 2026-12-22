const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { createDelivery } = require('../delivery');

const card = { key: 'winner:c1', challengeId: 'c1', roomId: '!r:x', message: 'Ann won' };
let chat, matrix, order;
const save = (how) => async (a) => {
  await null; // a real save takes a moment, so overlapping checks interleave
  if (chat.has(a.key)) return false;
  chat.set(a.key, how);
  order.push('app');
  return true;
};
const deliver = (over = {}) => createDelivery({
  postToApp: save('pushed'), saveToChat: save('saved only'),
  copyToMatrix: async (a) => { matrix.push(a.key); order.push('matrix'); }, ...over,
});
const down = async () => { throw new Error('down'); };
beforeEach(() => { chat = new Map(); matrix = []; order = []; });

test('saved to the app first, then copied to Matrix', async () => {
  assert.equal(await deliver()(card), 'posted');
  assert.deepEqual(order, ['app', 'matrix']);
});

test('Matrix down: it appears once in the app and is not posted again', async () => {
  const send = deliver({ copyToMatrix: down });
  assert.equal(await send(card), 'posted');
  assert.equal(await send(card), 'duplicate');
  assert.equal(chat.size, 1);
});

test('no Matrix room: it still appears once in the app', async () => {
  const send = deliver({ copyToMatrix: async ({ roomId }) => { if (roomId) matrix.push(roomId); } });
  const noRoom = { ...card, roomId: null };
  assert.deepEqual([await send(noRoom), await send(noRoom)], ['posted', 'duplicate']);
  assert.deepEqual([chat.size, matrix.length], [1, 0]);
});

test('restarted between saving and the Matrix copy: the room misses it, the app keeps one', async () => {
  chat.set(card.key, 'pushed'); // saved just before the bot stopped
  assert.equal(await deliver()(card), 'duplicate');
  assert.deepEqual([chat.size, matrix.length], [1, 0]);
});

test('two overlapping checks post it once in each place', async () => {
  const send = deliver();
  assert.deepEqual((await Promise.all([send(card), send(card)])).sort(), ['duplicate', 'posted']);
  assert.deepEqual([chat.size, matrix.length], [1, 1]);
});

test('backend down: saved straight to the chat, once', async () => {
  const send = deliver({ postToApp: down });
  assert.equal(await send(card), 'posted');
  assert.equal(chat.get(card.key), 'saved only');
  assert.equal(await send(card), 'duplicate');
});

test('the backend saved it but its answer got lost: still only one', async () => {
  const post = save('pushed');
  assert.equal(await deliver({ postToApp: async (a) => { await post(a); return down(); } })(card), 'duplicate');
  assert.equal(chat.size, 1);
});

test('nothing could save it: failed, and nothing goes to Matrix', async () => {
  assert.equal(await deliver({ postToApp: down, saveToChat: down })(card), 'failed');
  assert.deepEqual([chat.size, matrix.length], [0, 0]);
});
