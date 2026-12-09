const express = require('express');
const router = express.Router();
const { protect, protectForModerationAppeal, restrictTo } = require('../middleware/authMiddleware');
const controller = require('../controllers/contentModerationController');

const adminGuard = [protect, restrictTo('admin')];

router.get('/records/:recordId', protectForModerationAppeal, controller.getMyRecord);
router.post('/:recordId/appeal', protectForModerationAppeal, controller.appeal);
router.get('/admin/summary', ...adminGuard, controller.summary);
router.get('/admin/queue', ...adminGuard, controller.listQueue);
router.get('/admin/:recordId', ...adminGuard, controller.getRecord);
router.post('/admin/:recordId/action', ...adminGuard, controller.adminAction);
router.post('/admin/users/:userId/reset-strikes', ...adminGuard, controller.resetStrikes);

module.exports = router;
