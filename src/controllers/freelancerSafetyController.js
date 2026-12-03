const mongoose = require('mongoose');
const User = require('../models/User');
const FreelancerSafetyReport = require('../models/FreelancerSafetyReport');
const { notifyAdmins } = require('../services/notificationService');
const { recordBehaviorActivity } = require('../services/behaviorActivityService');

const CATEGORIES = ['identity', 'payment', 'communication', 'work_samples', 'other'];
const OPEN_STATUSES = ['PENDING', 'UNDER_REVIEW'];

exports.reportFreelancer = async (req, res) => {
  try {
    if (req.user.role !== 'client') {
      return res.status(403).json({ message: 'Only client accounts can submit a freelancer safety report.' });
    }
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid freelancer profile.' });
    }

    const freelancer = await User.findOne({
      _id: req.params.id,
      role: 'freelancer',
      status: { $nin: ['suspended', 'removed'] },
    }).select('_id name');
    if (!freelancer) return res.status(404).json({ message: 'Freelancer profile not found.' });
    if (String(freelancer._id) === String(req.user._id)) {
      return res.status(400).json({ message: 'You cannot report your own profile.' });
    }

    const category = req.body?.category;
    const details = typeof req.body?.details === 'string' ? req.body.details.trim() : '';
    if (!CATEGORIES.includes(category)) {
      return res.status(400).json({ message: 'Choose a valid report category.' });
    }
    if (details.length < 20 || details.length > 2000) {
      return res.status(400).json({ message: 'Please provide 20 to 2000 characters of detail.' });
    }

    const existing = await FreelancerSafetyReport.exists({
      freelancer: freelancer._id,
      reporter: req.user._id,
      status: { $in: OPEN_STATUSES },
    });
    if (existing) {
      return res.status(409).json({ message: 'You already have an open report for this profile.' });
    }

    const report = await FreelancerSafetyReport.create({
      freelancer: freelancer._id,
      reporter: req.user._id,
      category,
      details,
    });

    await recordBehaviorActivity({
      userId: freelancer._id,
      userRole: 'freelancer',
      eventType: 'REPORT_RECEIVED',
      targetId: report._id,
      recipientId: req.user._id,
    }).catch((error) => console.error('[Freelancer safety report activity]', error.message));

    await notifyAdmins({
      type: 'admin_review_needed',
      title: 'Freelancer safety report needs review',
      message: `A client submitted a safety report about freelancer ${freelancer.name || freelancer._id}.`,
      link: '/admin/safety-reports',
      data: {
        kind: 'profile',
        summary: `Review a client-submitted freelancer safety report (${report._id}).`,
      },
      payload: { reportId: String(report._id) },
    });

    return res.status(201).json({
      message: 'Your report was sent to the Safire review team. It will not automatically affect the freelancer account.',
      reportId: report._id,
    });
  } catch (error) {
    console.error('[Freelancer safety report]', error.message);
    return res.status(500).json({ message: 'Could not submit the safety report.' });
  }
};
