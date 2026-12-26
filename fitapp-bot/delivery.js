// Sends an Announcement: to the app's chat first, with a push notification, then a
// copy to Matrix if that is possible (docs/adr/0005).
//
//   postToApp      through the backend, which saves it and sends the push.
//   saveToChat     straight to MongoDB, without a push, if the backend can't.
//                  Both resolve to true if they saved it and false if its key was
//                  already there, and reject if they could not save it.
//   copyToMatrix   may do nothing (no room, not connected) and may fail.
//
// Resolves to 'posted', 'duplicate' or 'failed'. Only a failed one may be tried
// again. Whether Matrix got its copy never matters for that.
const createDelivery = ({ postToApp, saveToChat, copyToMatrix }) => async (announcement) => {
  let saved;
  try {
    saved = await postToApp(announcement);
  } catch (err) {
    console.error(`⚠️  Backend could not post ${announcement.key}: ${err.message}`);
    try {
      // If the backend did save it but its answer got lost, the key is already there.
      saved = await saveToChat(announcement);
    } catch (dbErr) {
      console.error(`❌ Could not save ${announcement.key}: ${dbErr.message}`);
      return 'failed';
    }
  }
  if (!saved) return 'duplicate';
  try {
    await copyToMatrix(announcement);
  } catch (err) {
    console.error(`⚠️  Could not copy ${announcement.key} to Matrix: ${err.message}`);
  }
  return 'posted';
};

module.exports = { createDelivery };
