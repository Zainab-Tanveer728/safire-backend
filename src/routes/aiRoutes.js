const express            = require('express');
const router             = express.Router();
const { protect }        = require('../middleware/authMiddleware');
const { requirePlatformFeature } = require('../middleware/platformFeature');
const { processProfile } = require('../controllers/aiController');

router.post('/process', protect, requirePlatformFeature('aiProfileAnalysis'), processProfile);

module.exports = router;