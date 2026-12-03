// src/routes/scamRoutes.js   (NEW; mount in app.js:  app.use('/api/admin/scam', require('./routes/scamRoutes'));)
// Module 4 (FE-1) admin endpoints. Admin only.
const express = require('express');
const router  = express.Router();
const { protect } = require('../middleware/authMiddleware');
const c = require('../controllers/scamController');

const adminOnly = (req, res, next) =>
  req.user && req.user.role === 'admin' ? next() : res.status(403).json({ message: 'Only admins can do this.' });

router.use(protect, adminOnly);

router.get ('/stats',                 c.stats);        // M27 cards
router.get ('/queue',                 c.queue);        // M27 flagged table
router.get ('/jobs/:id',              c.getOne);       // M28 analysis
router.post('/jobs/:id/approve',      c.approve);      // Mark Safe
router.post('/jobs/:id/flag',         c.flag);         // Flag (warn the client)
router.post('/jobs/:id/confirm-scam', c.confirmScam);  // Confirm Scam (remove the post)
router.post('/jobs/:id/rescan',       c.rescan);

module.exports = router;