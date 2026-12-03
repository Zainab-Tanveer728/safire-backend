// src/routes/fakeProfileRoutes.js   (mount in app.js:  app.use('/api/admin/fake-profiles', require('./routes/fakeProfileRoutes'));)
// Module 4 (FE-3) admin endpoints. Admin only.
const express = require('express');
const router  = express.Router();
const { protect } = require('../middleware/authMiddleware');
const c = require('../controllers/fakeProfileController');

const adminOnly = (req, res, next) =>
  req.user && req.user.role === 'admin' ? next() : res.status(403).json({ message: 'Only admins can do this.' });

router.use(protect, adminOnly);

// fixed paths first, the /:id ones last
router.get ('/stats',                     c.stats);               // M29 cards
router.get ('/',                          c.list);                // M29 table
router.post('/run',                       c.run);                 // Run Analysis
router.get ('/run/status',                c.runStatus);

router.get ('/:id',                       c.getOne);              // View Report
router.post('/:id/analyze',               c.analyzeOne);
router.post('/:id/review',                c.review);

module.exports = router;