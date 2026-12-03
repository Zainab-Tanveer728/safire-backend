// src/routes/trustScoreRoutes.js   (mount in app.js:  app.use('/api/admin/trust', require('./routes/trustScoreRoutes'));)
// Module 4 (FE-4) admin endpoints. Admin only.
const express = require('express');
const router  = express.Router();
const { protect } = require('../middleware/authMiddleware');
const c = require('../controllers/trustScoreController');

const adminOnly = (req, res, next) =>
  req.user && req.user.role === 'admin' ? next() : res.status(403).json({ message: 'Only admins can do this.' });

router.use(protect, adminOnly);

router.get ('/overview',                  c.overview);          // M30 ring + weight bars
router.get ('/users/:id',                 c.getUser);
router.post('/users/:id/recalculate',     c.recalculateOne);    // Recalculate Score
router.post('/recalculate-all',           c.recalculateAll);    // Recalculate All
router.get ('/run/status',                c.runStatus);
router.get ('/alerts',                    c.alerts);            // Active System Warnings / View All Warnings
router.post('/alerts/:id/resolve',        c.resolveAlert);
router.get ('/config',                    c.getConfig);         // Alert Configuration
router.put ('/config',                    c.saveConfig);        // Save Configuration

module.exports = router;