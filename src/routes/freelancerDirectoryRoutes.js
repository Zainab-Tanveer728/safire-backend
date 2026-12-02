// src/routes/freelancerDirectoryRoutes.js   (mounted at /api/freelancers)
const express = require('express');
const router  = express.Router();
const { protect } = require('../middleware/authMiddleware');
const c = require('../controllers/jobController');
const safety = require('../controllers/freelancerSafetyController');

router.get('/',    protect, c.directory);
router.get('/:id', protect, c.freelancerProfile);
router.post('/:id/safety-reports', protect, safety.reportFreelancer);
module.exports = router;