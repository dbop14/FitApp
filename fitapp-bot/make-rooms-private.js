// Finds Challenge rooms in Matrix that anyone can join or find, made before new rooms
// were private (see matrixRoom.js).
//
//   node make-rooms-private.js            list them, change nothing
//   node make-rooms-private.js --apply    make them invite-only and unlisted; people already in stay in
//
// It asks Matrix, not MongoDB, so it also finds rooms of deleted Challenges. A room
// counts as a Challenge's if the bot is in it and its name ends the way ours do.
const sdk = require('matrix-js-sdk');
require('dotenv').config();

const NAME_ENDING = ' - Fitness Challenge';

const state = async (client, roomId, type) => {
  try {
    return await client.getStateEvent(roomId, type, '');
  } catch (err) {
    if (err.errcode === 'M_NOT_FOUND') return {}; // never set
    throw err;
  }
};

const main = async () => {
  const client = sdk.createClient({ baseUrl: process.env.MATRIX_HOMESERVER_URL || 'http://synapse:8008' });
  const { access_token: token } = await client.login('m.login.password', {
    identifier: { type: 'm.id.user', user: process.env.BOT_USERNAME || 'fitness_motivator' },
    password: process.env.BOT_PASSWORD,
  });
  client.setAccessToken(token);

  const apply = process.argv.includes('--apply');
  let found = 0;
  let failed = 0;
  for (const roomId of (await client.getJoinedRooms()).joined_rooms) {
    let label = roomId;
    try {
      const { name = '' } = await state(client, roomId, 'm.room.name');
      if (!name.endsWith(NAME_ENDING)) continue;
      label = `${name} (${roomId})`;
      const { join_rule: joinRule } = await state(client, roomId, 'm.room.join_rules');
      const { visibility } = await client.getRoomDirectoryVisibility(roomId);
      if (joinRule !== 'public' && visibility !== 'public') continue;
      found += 1;
      console.log(`${label}: ${joinRule === 'public' ? 'anyone can join' : 'invite only'}, ${visibility === 'public' ? 'listed' : 'not listed'}`);
      if (apply) {
        await client.sendStateEvent(roomId, 'm.room.join_rules', { join_rule: 'invite' }, '');
        await client.setRoomDirectoryVisibility(roomId, 'private');
      }
    } catch (err) {
      failed += 1;
      console.error(`${label}: failed, ${err.message}`);
    }
  }
  console.log(`${found} open Challenge rooms found, ${failed} failed. ${apply ? 'The rest are now private.' : 'Nothing changed.'}`);
  return failed ? 1 : 0;
};

main().then((code) => process.exit(code), (err) => { console.error(`Failed: ${err.message}`); process.exit(1); });
