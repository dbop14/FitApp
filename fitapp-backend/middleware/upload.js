const fs = require('fs/promises');
const path = require('path');
const multer = require('multer');

const PHOTO_DIR = 'uploads/challenges';

// The type comes from the file's first bytes. The name and type the client sends are not
// trusted, and are often wrong anyway: the app converts photos without renaming them.
// SVG is left out on purpose because it can contain scripts.
function photoExtension(data) {
  const text = (start, end) => data.toString('latin1', start, end);
  if (text(0, 3) === '\xff\xd8\xff') return '.jpg';
  if (text(0, 8) === '\x89PNG\r\n\x1a\n') return '.png';
  if (['GIF87a', 'GIF89a'].includes(text(0, 6))) return '.gif';
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return '.webp';
  return null;
}

const receive = multer({
  storage: multer.memoryStorage(), // checked before anything is written
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB limit
}).single('photo');

// Stores the uploaded `photo` and sets req.photoUrl.
function savePhoto(req, res, next) {
  receive(req, res, async (err) => {
    if (err) {
      const tooLarge = err.code === 'LIMIT_FILE_SIZE';
      return res.status(400).json({ error: tooLarge ? 'File is too large. Maximum size is 5MB.' : err.message || 'File upload error' });
    }
    if (!req.file) return res.status(400).json({ error: 'No photo file provided' });
    const extension = photoExtension(req.file.buffer);
    if (!extension) return res.status(400).json({ error: 'That file is not a JPG, PNG, GIF or WebP image.' });
    try {
      const filename = `challenge-${Date.now()}-${Math.round(Math.random() * 1E9)}${extension}`;
      // Made here, not in the Dockerfile: the uploads volume hides folders from the image.
      await fs.mkdir(PHOTO_DIR, { recursive: true });
      await fs.writeFile(path.join(PHOTO_DIR, filename), req.file.buffer);
      req.photoUrl = `/${PHOTO_DIR}/${filename}`;
    } catch (writeError) {
      console.error('Error storing photo:', writeError);
      return res.status(500).json({ error: 'Failed to store photo' });
    }
    return next();
  });
}

module.exports = { savePhoto };
