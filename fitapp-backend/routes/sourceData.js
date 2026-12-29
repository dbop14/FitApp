// "Delete my data" for one source (docs/adr/0006). Always the signed-in User's own.
//
//   GET    /api/source-data/:source    what would be deleted, what stays, and what blocks it
//   DELETE /api/source-data/:source    delete it; 409 with the blocking Challenges if it can't be
//
// ?unknownWeights=true includes weights that may have been typed in or synced.
const express = require('express');
const router = express.Router();
const User = require('../models/User');
const { requireUser } = require('../middleware/challengeAccess');
const { broadcastUserUpdate } = require('./realtime');
const { isDeletableSource, previewDeletion, deleteSourceData, DeletionBlocked } = require('../services/health/deleteSourceData');

router.use(requireUser);

const handle = (action) => async (req, res) => {
  const { source } = req.params;
  const { googleId } = req.user;
  try {
    if (!isDeletableSource(source)) return res.status(404).json({ error: 'Unknown data source' });
    if (!(await User.exists({ googleId }))) return res.status(404).json({ error: 'User not found' });
    return res.json(await action(googleId, source, { unknownWeights: req.query.unknownWeights === 'true' }));
  } catch (err) {
    if (err instanceof DeletionBlocked) {
      const names = err.challenges.map((c) => `"${c.name}"`).join(', ');
      return res.status(409).json({
        error: `Still used by ${names}. Leave it or wait for its Official Result.`,
        blocking: err.challenges,
      });
    }
    console.error(`❌ Data deletion (${req.method} ${source}) failed for user ${googleId}:`, err.message);
    return res.status(500).json({ error: 'Something went wrong. Nothing was deleted, so please try again.' });
  }
};

router.get('/:source', handle(previewDeletion));
router.delete('/:source', handle(async (googleId, source, options) => {
  const result = await deleteSourceData(googleId, source, options);
  console.log(`🗑️ User ${googleId} deleted their ${source} data`);
  broadcastUserUpdate(googleId, result);
  return result;
}));

module.exports = router;
