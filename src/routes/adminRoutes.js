// src/routes/adminRoutes.js

const express = require('express');
const mongoose = require('mongoose');
const router  = express.Router();

const User = require('../models/User');
const { scheduleProfileAnalysis } = require('../services/fakeProfileService');
const Project = require('../models/Project');
const Job = require('../models/Job');
const Proposal = require('../models/proposal');
const Review = require('../models/Review');
const Dispute = require('../models/Dispute');
const AdminAuditLog = require('../models/AdminAuditLog');
const PlatformSettings = require('../models/PlatformSettings');
const PlatformAnnouncement = require('../models/PlatformAnnouncement');
const BehaviorAnalysis = require('../models/BehaviorAnalysis');
const FreelancerSafetyReport = require('../models/FreelancerSafetyReport');
const { notify, notifyMany } = require('../services/notificationService');
const { FEATURE_COLUMNS } = require('../services/behaviorFeatureService');
const { assessUserBehavior } = require('../services/behaviorDetectionService');
const { checkDatabase, checkAiServices } = require('../services/systemHealthService');
const { getAdminDashboardStreamStatus } = require('../socket/adminDashboardEvents');
const { protect, restrictTo } = require('../middleware/authMiddleware');
const adminGuard = [protect, restrictTo('admin')];
const behaviorRetryCooldowns = new Map();
const { loadDispute } = require('../middleware/changeRequestAccess');
const disputeController = require('../controllers/disputeController');
const PLATFORM_FEATURES = [
  'aiProfileAnalysis',
  'proposals',
  'skillGap',
  'resumeEnhancer',
  'gigOptimizer',
  'meetings',
  'requirementExtraction',
  'marketplace',
];

async function writeAudit(req, action, { targetUserId, targetEmail, reason, metadata } = {}) {
  await AdminAuditLog.create({
    adminId: req.user._id,
    action,
    targetUserId,
    targetEmail,
    reason,
    metadata,
  });
}

function validObjectId(param, label) {
  return (req, res, next) => mongoose.isValidObjectId(req.params[param])
    ? next()
    : res.status(400).json({ message: `Invalid ${label} id.` });
}

function csvCell(value) {
  const text = value && typeof value === 'object' ? JSON.stringify(value) : String(value ?? '');
  const safeText = /^[\s]*[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safeText.replace(/"/g, '""')}"`;
}

function csvResponse(res, filename, columns, rows) {
  const csv = [
    columns.map(csvCell).join(','),
    ...rows.map((row) => columns.map((column) => csvCell(row[column])).join(',')),
  ].join('\r\n');
  res.type('text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  return res.send(csv);
}

router.get('/dashboard/activity', ...adminGuard, async (req, res) => {
  try {
    const days = Math.min(90, Math.max(7, Number.parseInt(req.query.days, 10) || 14));
    const from = new Date();
    from.setHours(0, 0, 0, 0);
    from.setDate(from.getDate() - days + 1);
    const groupByDay = [
      { $match: { createdAt: { $gte: from } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, count: { $sum: 1 } } },
    ];
    const [users, jobs, projects, proposals, recentUsers, recentProjects, recentJobs] = await Promise.all([
      User.aggregate([{ ...groupByDay[0], $match: { ...groupByDay[0].$match, role: { $ne: 'admin' } } }, groupByDay[1]]),
      Job.aggregate(groupByDay),
      Project.aggregate(groupByDay),
      Proposal.aggregate(groupByDay),
      User.find({ role: { $ne: 'admin' } }).select('name email role status createdAt').sort({ createdAt: -1 }).limit(6).lean(),
      Project.find({}).select('title status client freelancer createdAt completedAt updatedAt').populate('client', 'name').populate('freelancer', 'name').sort({ updatedAt: -1 }).limit(6).lean(),
      Job.find({}).select('title status client createdAt updatedAt').populate('client', 'name').sort({ updatedAt: -1 }).limit(6).lean(),
    ]);
    const byDay = (rows) => Object.fromEntries(rows.map((row) => [row._id, row.count]));
    const usersByDay = byDay(users);
    const jobsByDay = byDay(jobs);
    const projectsByDay = byDay(projects);
    const proposalsByDay = byDay(proposals);
    const timeline = Array.from({ length: days }, (_, index) => {
      const date = new Date(from);
      date.setDate(from.getDate() + index);
      const day = date.toISOString().slice(0, 10);
      return {
        date: day,
        users: usersByDay[day] || 0,
        jobs: jobsByDay[day] || 0,
        projects: projectsByDay[day] || 0,
        proposals: proposalsByDay[day] || 0,
      };
    });
    const recentActivity = [
      ...recentUsers.map((user) => ({
        type: 'user',
        label: user.name || user.email || 'New account',
        message: `New ${user.role || 'user'} account${user.email ? ` · ${user.email}` : ''}.`,
        status: user.status,
        at: user.createdAt,
      })),
      ...recentProjects.map((project) => ({
        type: 'project',
        label: project.title || 'Project update',
        message: `${project.status || 'Updated'} · Client: ${project.client?.name || 'not available'} · Freelancer: ${project.freelancer?.name || 'not available'}.`,
        status: project.status,
        at: project.updatedAt || project.createdAt,
      })),
      ...recentJobs.map((job) => ({
        type: 'job',
        label: job.title || 'Job update',
        message: `${job.status || 'Updated'} · Posted by ${job.client?.name || 'client name not available'}.`,
        status: job.status,
        at: job.updatedAt || job.createdAt,
      })),
    ].sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 15);
    return res.json({ timeline, recentActivity, generatedAt: new Date() });
  } catch (error) {
    console.error('[Admin dashboard activity]', error.message);
    return res.status(500).json({ message: 'Could not load platform activity.' });
  }
});

router.get('/reports/export.csv', ...adminGuard, async (req, res) => {
  try {
    const { type = 'users', from: fromQuery, to: toQuery } = req.query;
    const validTypes = ['users', 'projects', 'jobs', 'proposals', 'disputes', 'behavior', 'audit'];
    if (!validTypes.includes(type)) return res.status(400).json({ message: 'Choose a supported report type.' });
    const from = fromQuery ? new Date(fromQuery) : new Date(0);
    const to = toQuery ? new Date(toQuery) : new Date();
    if (toQuery && /^\d{4}-\d{2}-\d{2}$/.test(String(toQuery))) to.setUTCHours(23, 59, 59, 999);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) {
      return res.status(400).json({ message: 'Choose a valid date range.' });
    }
    const dateRange = { $gte: from, $lte: to };
    const limit = 10000;
    if (type === 'users') {
      const rows = await User.find({ role: { $ne: 'admin' }, createdAt: dateRange })
        .select('name email role status isVerified createdAt updatedAt').sort({ createdAt: -1 }).limit(limit).lean();
      return csvResponse(res, 'safire-users.csv', ['name', 'email', 'role', 'status', 'isVerified', 'createdAt', 'updatedAt'], rows);
    }
    if (type === 'projects') {
      const rows = await Project.find({ createdAt: dateRange }).populate('client', 'name email').populate('freelancer', 'name email')
        .sort({ createdAt: -1 }).limit(limit).lean();
      return csvResponse(res, 'safire-projects.csv', ['_id', 'title', 'status', 'client', 'freelancer', 'budget', 'currency', 'createdAt', 'completedAt', 'deadline', 'milestones'], rows);
    }
    if (type === 'jobs') {
      const rows = await Job.find({ createdAt: dateRange }).populate('client', 'name email')
        .sort({ createdAt: -1 }).limit(limit).lean();
      return csvResponse(res, 'safire-jobs.csv', ['_id', 'title', 'status', 'client', 'budgetMin', 'budgetMax', 'skills', 'createdAt', 'updatedAt'], rows);
    }
    if (type === 'proposals') {
      const rows = await Proposal.find({ createdAt: dateRange }).populate('freelancer', 'name email')
        .select('-generatedProposal -versions').sort({ createdAt: -1 }).limit(limit).lean();
      return csvResponse(res, 'safire-proposals.csv', ['_id', 'freelancer', 'jobTitle', 'status', 'generationSource', 'version', 'createdAt', 'submittedAt'], rows);
    }
    if (type === 'disputes') {
      const rows = await Dispute.find({ createdAt: dateRange }).populate('project', 'title status')
        .populate('raisedBy', 'name email role').populate('resolution.resolvedBy', 'name email')
        .sort({ createdAt: -1 }).limit(limit).lean();
      return csvResponse(res, 'safire-disputes.csv', ['_id', 'project', 'requirementId', 'raisedBy', 'raisedByRole', 'status', 'reason', 'resolution', 'createdAt', 'updatedAt'], rows);
    }
    if (type === 'behavior') {
      const rows = await BehaviorAnalysis.find({ createdAt: dateRange })
        .populate('userId', 'name email role').populate('reviewedBy', 'name email')
        .sort({ createdAt: -1 }).limit(limit).lean();
      return csvResponse(res, 'safire-behavior-analysis.csv', ['_id', 'userId', 'userRole', 'status', 'isAnomaly', 'isSuspicious', 'riskLevel', 'analysisStatus', 'groqStatus', 'modelName', 'modelVersion', 'features', 'evidence', 'explanation', 'reviewedBy', 'reviewedAt', 'reviewNotes', 'createdAt'], rows);
    }
    const rows = await AdminAuditLog.find({ createdAt: dateRange })
      .populate('adminId', 'name email').populate('targetUserId', 'name email role')
      .sort({ createdAt: -1 }).limit(limit).lean();
    return csvResponse(res, 'safire-admin-audit.csv', ['_id', 'adminId', 'action', 'targetUserId', 'targetEmail', 'reason', 'metadata', 'createdAt'], rows);
  } catch (error) {
    console.error('[Admin report export]', error.message);
    return res.status(500).json({ message: 'Could not generate the requested report.' });
  }
});

router.get('/system/health', ...adminGuard, async (req, res) => {
  try {
    const [database, aiServices] = await Promise.all([
      checkDatabase(),
      checkAiServices(),
    ]);
    const { behaviorAi, groq } = aiServices;
    let settings = null;
    if (database.status === 'connected') {
      settings = await PlatformSettings.findOne({ key: 'global' }).select('registrationEnabled maintenanceMode').lean();
    }
    const components = { database, behaviorAi, groq };
    const overall = database.status !== 'connected'
      ? 'unavailable'
      : [behaviorAi, groq].some((component) => component.status !== 'connected')
        ? 'degraded'
        : 'healthy';
    return res.json({
      generatedAt: new Date(),
      overall,
      components,
      dashboardEvents: getAdminDashboardStreamStatus(),
      maintenanceMode: !!settings?.maintenanceMode,
      registrationsEnabled: settings?.registrationEnabled !== false,
      processUptimeSeconds: Math.floor(process.uptime()),
      memoryUsageBytes: process.memoryUsage().heapUsed,
    });
  } catch (error) {
    console.error('[Admin system health]', error.message);
    return res.status(500).json({ message: 'Could not load system health.' });
  }
});

router.get('/settings', ...adminGuard, async (req, res) => {
  try {
    const settings = await PlatformSettings.findOneAndUpdate(
      { key: 'global' },
      { $setOnInsert: { key: 'global', updatedBy: req.user._id } },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
    ).lean();
    return res.json({ settings });
  } catch (error) {
    console.error('[Admin platform settings]', error.message);
    return res.status(500).json({ message: 'Could not load platform settings.' });
  }
});

router.patch('/settings', ...adminGuard, async (req, res) => {
  try {
    const { registrationEnabled, maintenanceMode, featureFlags } = req.body || {};
    if (registrationEnabled !== undefined && typeof registrationEnabled !== 'boolean') {
      return res.status(400).json({ message: 'registrationEnabled must be a boolean.' });
    }
    if (maintenanceMode !== undefined && typeof maintenanceMode !== 'boolean') {
      return res.status(400).json({ message: 'maintenanceMode must be a boolean.' });
    }
    if (featureFlags !== undefined && (!featureFlags || typeof featureFlags !== 'object' || Array.isArray(featureFlags))) {
      return res.status(400).json({ message: 'featureFlags must be an object.' });
    }
    const flags = {};
    for (const [key, value] of Object.entries(featureFlags || {})) {
      if (!PLATFORM_FEATURES.includes(key) || typeof value !== 'boolean') {
        return res.status(400).json({ message: `Invalid platform feature setting: ${key}.` });
      }
      flags[`featureFlags.${key}`] = value;
    }
    const update = {
      ...(registrationEnabled !== undefined && { registrationEnabled }),
      ...(maintenanceMode !== undefined && { maintenanceMode }),
      ...flags,
      updatedBy: req.user._id,
    };
    const settings = await PlatformSettings.findOneAndUpdate(
      { key: 'global' },
      { $set: update, $setOnInsert: { key: 'global' } },
      { upsert: true, returnDocument: 'after', runValidators: true },
    ).lean();
    await writeAudit(req, 'platform_settings_updated', { metadata: update });
    return res.json({ settings });
  } catch (error) {
    console.error('[Admin platform settings update]', error.message);
    return res.status(500).json({ message: 'Could not update platform settings.' });
  }
});

router.get('/announcements', ...adminGuard, async (req, res) => {
  try {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    const [announcements, total] = await Promise.all([
      PlatformAnnouncement.find({}).populate('createdBy', 'name email').sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      PlatformAnnouncement.countDocuments({}),
    ]);
    return res.json({ announcements, total, page, totalPages: Math.ceil(total / limit) });
  } catch (error) {
    console.error('[Admin announcements]', error.message);
    return res.status(500).json({ message: 'Could not load announcements.' });
  }
});

router.post('/announcements', ...adminGuard, async (req, res) => {
  try {
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
    const audience = req.body?.audience;
    const link = typeof req.body?.link === 'string' ? req.body.link.trim() : '';
    const highPriority = req.body?.highPriority === true;
    if (title.length < 3 || title.length > 120 || body.length < 10 || body.length > 4000) {
      return res.status(400).json({ message: 'Title must be 3–120 characters and message 10–4000 characters.' });
    }
    if (!['all', 'client', 'freelancer'].includes(audience)) {
      return res.status(400).json({ message: 'Choose all users, clients, or freelancers as the audience.' });
    }
    const isInternalPath = link.startsWith('/') && !link.startsWith('//') && !link.startsWith('/\\');
    const isHttpsUrl = /^https:\/\/[^\s]+$/i.test(link);
    if (link && !isInternalPath && !isHttpsUrl) {
      return res.status(400).json({ message: 'Announcement link must be a relative path or HTTPS URL.' });
    }
    const recipientFilter = {
      status: { $nin: ['suspended', 'removed'] },
      ...(audience === 'all' ? { role: { $in: ['client', 'freelancer'] } } : { role: audience }),
    };
    const recipients = await User.find(recipientFilter).select('_id').lean();
    const announcement = await PlatformAnnouncement.create({
      title, body, audience, link, highPriority, recipientCount: recipients.length, createdBy: req.user._id,
    });
    const delivered = await notifyMany(recipients.map((user) => user._id), {
      type: 'announcement',
      data: { title, body, link, highPriority },
    });
    const deliveredCount = delivered.filter(Boolean).length;
    announcement.deliveredCount = deliveredCount;
    await announcement.save();
    await writeAudit(req, 'announcement_sent', {
      reason: title,
      metadata: { audience, recipients: recipients.length, deliveredCount, announcementId: announcement._id },
    });
    return res.status(201).json({ announcement, deliveredCount });
  } catch (error) {
    console.error('[Admin announcement send]', error.message);
    return res.status(500).json({ message: 'Could not send the announcement.' });
  }
});

router.get('/disputes', ...adminGuard, async (req, res) => {
  try {
    const status = req.query.status === 'resolved' ? 'resolved' : 'open';
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    const [disputes, total] = await Promise.all([
      Dispute.find({ status })
        .populate('project', 'title status client freelancer')
        .populate('requirement', 'requirementId text type')
        .populate('raisedBy', 'name email role')
        .populate('resolution.resolvedBy', 'name email')
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Dispute.countDocuments({ status }),
    ]);
    return res.json({ disputes, total, page, totalPages: Math.ceil(total / limit) });
  } catch (error) {
    console.error('[Admin disputes]', error.message);
    return res.status(500).json({ message: 'Could not load disputes.' });
  }
});

router.post('/disputes/:id/resolve', ...adminGuard, loadDispute('id'), disputeController.resolve);

router.get('/content/jobs', ...adminGuard, async (req, res) => {
  try {
    const filter = { status: { $ne: 'draft' } };
    if (['visible', 'hidden'].includes(req.query.moderationStatus)) {
      filter.moderationStatus = req.query.moderationStatus;
    }
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    const [jobs, total] = await Promise.all([
      Job.find(filter).populate('client', 'name email').populate('moderatedBy', 'name')
        .sort({ updatedAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      Job.countDocuments(filter),
    ]);
    return res.json({ jobs, total, page, totalPages: Math.ceil(total / limit) });
  } catch (error) {
    console.error('[Admin content moderation queue]', error.message);
    return res.status(500).json({ message: 'Could not load content moderation queue.' });
  }
});

router.post('/jobs/:jobId/moderate', ...adminGuard, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.jobId)) return res.status(400).json({ message: 'Invalid job id.' });
    const { action, reason } = req.body || {};
    if (!['hide', 'restore'].includes(action)) return res.status(400).json({ message: 'Choose hide or restore.' });
    const cleanReason = typeof reason === 'string' ? reason.trim() : '';
    if (action === 'hide' && cleanReason.length < 5) {
      return res.status(400).json({ message: 'Provide a moderation reason of at least five characters.' });
    }
    const job = await Job.findById(req.params.jobId);
    if (!job) return res.status(404).json({ message: 'Job not found.' });
    if (job.status === 'draft') return res.status(409).json({ message: 'Draft jobs are not publicly visible and cannot be moderated.' });
    job.moderationStatus = action === 'hide' ? 'hidden' : 'visible';
    job.moderationReason = action === 'hide' ? cleanReason : '';
    job.moderatedBy = req.user._id;
    job.moderatedAt = new Date();
    await job.save();
    await writeAudit(req, action === 'hide' ? 'job_hidden' : 'job_restored', {
      targetUserId: job.client,
      reason: cleanReason,
      metadata: { jobId: job._id, title: job.title },
    });
    return res.json({ job });
  } catch (error) {
    console.error('[Admin job moderation]', error.message);
    return res.status(500).json({ message: 'Could not update job moderation status.' });
  }
});

router.get('/freelancer-safety-reports', ...adminGuard, async (req, res) => {
  try {
    const allowedStatuses = ['PENDING', 'UNDER_REVIEW', 'RESOLVED', 'DISMISSED'];
    const status = req.query.status || 'PENDING';
    if (!allowedStatuses.includes(status)) {
      return res.status(400).json({ message: 'Invalid safety report status.' });
    }
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    const filter = { status };
    const [reports, total] = await Promise.all([
      FreelancerSafetyReport.find(filter)
        .populate('freelancer', 'name email role')
        .populate('reporter', 'name email')
        .populate('reviewedBy', 'name email')
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      FreelancerSafetyReport.countDocuments(filter),
    ]);
    return res.json({ reports, total, page, totalPages: Math.ceil(total / limit) });
  } catch (error) {
    console.error('[Admin freelancer safety reports]', error.message);
    return res.status(500).json({ message: 'Could not load freelancer safety reports.' });
  }
});

router.patch('/freelancer-safety-reports/:reportId', ...adminGuard, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.reportId)) {
      return res.status(400).json({ message: 'Invalid safety report id.' });
    }
    const { status, reviewNotes = '' } = req.body;
    if (!['UNDER_REVIEW', 'RESOLVED', 'DISMISSED'].includes(status)) {
      return res.status(400).json({ message: 'Choose a valid safety report decision.' });
    }
    if (typeof reviewNotes !== 'string' || reviewNotes.length > 2000) {
      return res.status(400).json({ message: 'Review notes must be 2000 characters or fewer.' });
    }
    const report = await FreelancerSafetyReport.findById(req.params.reportId);
    if (!report) return res.status(404).json({ message: 'Safety report not found.' });
    report.status = status;
    report.reviewNotes = reviewNotes.trim();
    report.reviewedBy = req.user._id;
    report.reviewedAt = new Date();
    await report.save();
    return res.json({ report });
  } catch (error) {
    console.error('[Admin freelancer safety report review]', error.message);
    return res.status(500).json({ message: 'Could not update the safety report.' });
  }
});

router.get('/behavior-alerts', ...adminGuard, async (req, res) => {
  try {
    const allowedStatuses = [
      'NORMAL',
      'PENDING_AI',
      'NEEDS_REVIEW',
      'UNDER_REVIEW',
      'DISMISSED',
      'CONFIRMED',
      'VERIFIED_NORMAL',
    ];
    const status = req.query.status || 'NEEDS_REVIEW';
    if (!allowedStatuses.includes(status)) {
      return res.status(400).json({ message: 'Invalid behavior alert status.' });
    }
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    const filter = {
      status,
      ...(['NORMAL', 'VERIFIED_NORMAL'].includes(status) ? { isAnomaly: false } : {}),
    };
    const [alerts, total] = await Promise.all([
      BehaviorAnalysis.find(filter)
        .populate('userId', 'name email role')
        .populate('reviewedBy', 'name email')
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      BehaviorAnalysis.countDocuments(filter),
    ]);
    res.json({ alerts, total, page, totalPages: Math.ceil(total / limit) });
  } catch (error) {
    console.error('[Admin behavior alerts]', error.message);
    res.status(500).json({ message: 'Failed to load behavior alerts.' });
  }
});

router.get('/behavior-training-snapshots.csv', ...adminGuard, async (req, res) => {
  try {
    const role = req.query.userRole;
    if (role && !['client', 'freelancer'].includes(role)) {
      return res.status(400).json({ message: 'userRole must be client or freelancer.' });
    }
    const query = {
      status: 'VERIFIED_NORMAL',
      ...(role ? { userRole: role } : {}),
    };
    const rows = await BehaviorAnalysis.find(query)
      .select('userRole features')
      .sort({ createdAt: -1 })
      .limit(10000)
      .lean();
    const escapeCell = (value) => `"${String(value).replace(/"/g, '""')}"`;
    const csvRows = [
      ['userRole', ...FEATURE_COLUMNS].join(','),
      ...rows.map((row) => [
        escapeCell(row.userRole),
        ...FEATURE_COLUMNS.map((column) => row.features?.[column] ?? 0),
      ].join(',')),
    ];
    res.type('text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="behavior-training-snapshots.csv"');
    res.send(csvRows.join('\n'));
  } catch (error) {
    console.error('[Admin behavior training export]', error.message);
    res.status(500).json({ message: 'Failed to export reviewed behavior snapshots.' });
  }
});

router.get('/behavior-labeled-snapshots.csv', ...adminGuard, async (req, res) => {
  try {
    const role = req.query.userRole;
    if (role && !['client', 'freelancer'].includes(role)) {
      return res.status(400).json({ message: 'userRole must be client or freelancer.' });
    }
    const query = {
      status: { $in: ['VERIFIED_NORMAL', 'CONFIRMED'] },
      ...(role ? { userRole: role } : {}),
    };
    const rows = await BehaviorAnalysis.find(query)
      .select('userRole status features')
      .sort({ reviewedAt: -1 })
      .limit(10000)
      .lean();
    const escapeCell = (value) => `"${String(value).replace(/"/g, '""')}"`;
    const csvRows = [
      ['userRole', 'label', ...FEATURE_COLUMNS].join(','),
      ...rows.map((row) => [
        escapeCell(row.userRole),
        row.status === 'CONFIRMED' ? 1 : 0,
        ...FEATURE_COLUMNS.map((column) => row.features?.[column] ?? 0),
      ].join(',')),
    ];
    res.type('text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="behavior-labeled-snapshots.csv"');
    res.send(csvRows.join('\n'));
  } catch (error) {
    console.error('[Admin behavior labeled export]', error.message);
    res.status(500).json({ message: 'Failed to export reviewed behavior labels.' });
  }
});

router.post('/behavior-alerts/:analysisId/retry', ...adminGuard, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.analysisId)) {
      return res.status(400).json({ message: 'Invalid behavior alert id.' });
    }
    const analysis = await BehaviorAnalysis.findOne({
      _id: req.params.analysisId,
      analysisStatus: 'partial',
      status: { $in: ['PENDING_AI', 'NEEDS_REVIEW', 'UNDER_REVIEW'] },
    }).select('userId');
    if (!analysis) {
      return res.status(404).json({ message: 'No retryable partial assessment was found.' });
    }
    const retryKey = String(analysis._id);
    if (behaviorRetryCooldowns.has(retryKey)) {
      return res.status(429).json({ message: 'Wait 30 seconds before retrying this assessment again.' });
    }
    const cooldown = setTimeout(() => behaviorRetryCooldowns.delete(retryKey), 30000);
    cooldown.unref?.();
    behaviorRetryCooldowns.set(retryKey, cooldown);
    const updated = await assessUserBehavior(analysis.userId, analysis._id);
    if (!updated) {
      return res.status(409).json({ message: 'This assessment is no longer retryable.' });
    }
    res.json({ alert: updated });
  } catch (error) {
    console.error('[Admin behavior retry]', error.message);
    res.status(503).json({ message: 'Behavior AI is unavailable; the partial assessment was kept for review.' });
  }
});

router.patch('/behavior-alerts/:analysisId', ...adminGuard, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.analysisId)) {
      return res.status(400).json({ message: 'Invalid behavior alert id.' });
    }
    const { status, reviewNotes = '' } = req.body;
    if (!['UNDER_REVIEW', 'DISMISSED', 'CONFIRMED', 'VERIFIED_NORMAL'].includes(status)) {
      return res.status(400).json({ message: 'Choose a valid behavior review status.' });
    }
    if (typeof reviewNotes !== 'string' || reviewNotes.length > 2000) {
      return res.status(400).json({ message: 'Review notes must be 2000 characters or fewer.' });
    }
    const allowedCurrentStatuses = status === 'VERIFIED_NORMAL'
      ? ['NORMAL', 'NEEDS_REVIEW', 'UNDER_REVIEW']
      : ['NEEDS_REVIEW', 'UNDER_REVIEW'];
    const analysis = await BehaviorAnalysis.findOne({
      _id: req.params.analysisId,
      status: { $in: allowedCurrentStatuses },
    });
    if (!analysis) return res.status(404).json({ message: 'Behavior assessment not found or no longer reviewable.' });
    analysis.status = status;
    analysis.reviewNotes = reviewNotes.trim();
    analysis.reviewedBy = req.user._id;
    analysis.reviewedAt = new Date();
    await analysis.save();
    res.json({ alert: analysis });
  } catch (error) {
    console.error('[Admin behavior alert review]', error.message);
    res.status(500).json({ message: 'Failed to update behavior alert.' });
  }
});

// ── PING ──────────────────────────────────────────────────────────────────────
router.get('/ping', async (req, res) => {
  try {
    const count = await User.countDocuments({ role: { $ne: 'admin' } });
    res.json({ ok: true, nonAdminUserCount: count });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── GET /api/admin/dashboard/stats ────────────────────────────────────────────
router.get('/dashboard/stats', ...adminGuard, async (req, res) => {
  try {
    // Base filter: never count admin accounts in platform stats
    const NON_ADMIN = { role: { $ne: 'admin' } };

    const [
      totalUsers,
      totalFreelancers,
      totalClients,
      verifiedUsers,
      suspendedUsers,
      pendingUsers,
      newUsersThisWeek,
      removedUsers,
      activeProjects,
      completedProjects,
      openDisputes,
      openBehaviorAlerts,
      pendingSafetyReports,
      totalJobs,
      openJobs,
      proposalsGenerated,
      settings,
    ] = await Promise.all([
      User.countDocuments(NON_ADMIN),
      User.countDocuments({ role: 'freelancer' }),
      User.countDocuments({ role: 'client' }),
      User.countDocuments({ ...NON_ADMIN, isVerified: true }),
      User.countDocuments({ ...NON_ADMIN, status: 'suspended' }),
      User.countDocuments({ ...NON_ADMIN, status: 'pending' }),
      User.countDocuments({
        ...NON_ADMIN,
        createdAt: { $gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) },
      }),
      User.countDocuments({ ...NON_ADMIN, status: 'removed' }),
      Project.countDocuments({ status: { $in: ['active', 'paused', 'disputed'] } }),
      Project.countDocuments({ status: 'completed' }),
      Dispute.countDocuments({ status: 'open' }),
      BehaviorAnalysis.countDocuments({ status: { $in: ['NEEDS_REVIEW', 'UNDER_REVIEW'] } }),
      FreelancerSafetyReport.countDocuments({ status: { $in: ['PENDING', 'UNDER_REVIEW'] } }),
      Job.countDocuments({ status: { $ne: 'draft' } }),
      Job.countDocuments({ status: 'open', moderationStatus: { $ne: 'hidden' } }),
      Proposal.countDocuments({}),
      PlatformSettings.findOne({ key: 'global' }).select('registrationEnabled maintenanceMode').lean(),
    ]);

    res.json({
      totalUsers,
      totalFreelancers,
      totalClients,
      verifiedUsers,
      suspendedUsers,
      pendingUsers,
      newUsersThisWeek,
      removedUsers,
      proposalsGenerated,
      activeProjects,
      completedProjects,
      openDisputes,
      openBehaviorAlerts,
      pendingSafetyReports,
      totalJobs,
      openJobs,
      registrationsEnabled: settings?.registrationEnabled !== false,
      maintenanceMode: !!settings?.maintenanceMode,
      generatedAt: new Date(),
    });
  } catch (err) {
    console.error('[Admin Stats Error]', err);
    res.status(500).json({ message: 'Failed to fetch stats', error: err.message });
  }
});

// ── GET /api/admin/users ──────────────────────────────────────────────────────
router.get('/users', ...adminGuard, async (req, res) => {
  try {
    const { page = 1, limit = 10, search = '', role = 'all', status = 'all' } = req.query;

    // Always exclude admins from the user list
    const query = { role: { $ne: 'admin' } };
    if (!['all', 'client', 'freelancer'].includes(role)) {
      return res.status(400).json({ message: 'Choose a supported account role.' });
    }
    if (!['all', 'active', 'pending', 'suspended', 'removed'].includes(status)) {
      return res.status(400).json({ message: 'Choose a supported account status.' });
    }

    if (search) {
      query.$or = [
        { name:  { $regex: search, $options: 'i' } },
        { email: { $regex: search, $options: 'i' } },
      ];
    }
    // If a role filter is selected, override the $ne with the exact role
    // (role filter will never be 'admin' since we don't expose that option)
    if (role !== 'all') query.role = role;
    if (status !== 'all') query.status = status;

    const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 10));
    const [users, total, freelancers, clients, pending] = await Promise.all([
      User.find(query)
          .select('-password -__v')
          .sort({ createdAt: -1 })
          .skip((safePage - 1) * safeLimit)
          .limit(safeLimit)
          .lean(),
      User.countDocuments(query),
      User.countDocuments({ role: 'freelancer' }),
      User.countDocuments({ role: 'client' }),
      User.countDocuments({ role: { $ne: 'admin' }, status: 'pending' }),
    ]);

    res.json({
      users,
      total,
      totalPages: Math.ceil(total / safeLimit),
      overview: {
        total: await User.countDocuments({ role: { $ne: 'admin' } }),
        freelancers,
        clients,
        pending,
      },
    });
  } catch (err) {
    console.error('[Admin Users Error]', err);
    res.status(500).json({ message: 'Failed to fetch users', error: err.message });
  }
});

// ── GET /api/admin/users/:userId ──────────────────────────────────────────────
router.get('/users/:userId', ...adminGuard, validObjectId('userId', 'user'), async (req, res) => {
  try {
    const user = await User.findById(req.params.userId).select('-password -__v').lean();
    if (!user) return res.status(404).json({ message: 'User not found' });
    const projectField = user.role === 'client' || user.role === 'freelancer' ? user.role : null;
    const projectMatch = projectField ? { [projectField]: user._id } : { _id: null };
    const [projectSummary, reviewSummary, projects, jobs, proposals, auditEntries] = await Promise.all([
      Project.aggregate([
        { $match: projectMatch },
        {
          $group: {
            _id: null,
            total: { $sum: 1 },
            completed: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] } },
          },
        },
      ]),
      Review.aggregate([
        { $match: { reviewee: user._id, published: true, hidden: { $ne: true } } },
        { $group: { _id: null, count: { $sum: 1 }, average: { $avg: '$rating' } } },
      ]),
      Project.find(projectMatch).select('title status createdAt updatedAt completedAt').sort({ updatedAt: -1 }).limit(5).lean(),
      user.role === 'client'
        ? Job.find({ client: user._id }).select('title status createdAt updatedAt').sort({ updatedAt: -1 }).limit(5).lean()
        : [],
      user.role === 'freelancer'
        ? Proposal.find({ freelancer: user._id }).select('jobTitle status createdAt updatedAt submittedAt').sort({ updatedAt: -1 }).limit(5).lean()
        : [],
      AdminAuditLog.find({ targetUserId: user._id }).select('action reason createdAt').sort({ createdAt: -1 }).limit(5).lean(),
    ]);
    const summary = projectSummary[0] || { total: 0, completed: 0 };
    const recentActivity = [
      { message: `Account created with role: ${user.role}.`, timestamp: user.createdAt },
      ...projects.map((project) => ({
        message: `Project "${project.title}" is ${project.status}.`,
        timestamp: project.updatedAt || project.createdAt,
      })),
      ...jobs.map((job) => ({
        message: `Job "${job.title}" is ${job.status}.`,
        timestamp: job.updatedAt || job.createdAt,
      })),
      ...proposals.map((proposal) => ({
        message: `Proposal for "${proposal.jobTitle || 'a job'}" is ${proposal.status}.`,
        timestamp: proposal.updatedAt || proposal.submittedAt || proposal.createdAt,
      })),
      ...auditEntries.map((entry) => ({
        message: `Admin action: ${entry.action.replace(/_/g, ' ')}${entry.reason ? ` — ${entry.reason}` : ''}.`,
        timestamp: entry.createdAt,
      })),
    ].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp)).slice(0, 10);
    res.json({
      ...user,
      projectCount: summary.total,
      completedProjectCount: summary.completed,
      successRate: summary.total ? Math.round((summary.completed / summary.total) * 100) : 0,
      avgRating: reviewSummary[0] ? Number(reviewSummary[0].average.toFixed(1)) : null,
      reviewCount: reviewSummary[0]?.count || 0,
      recentActivity,
    });
  } catch (err) {
    console.error('[Admin user profile]', err.message);
    res.status(500).json({ message: 'Could not load user profile.' });
  }
});

// ── POST /api/admin/users ─────────────────────────────────────────────────────
router.post('/users', ...adminGuard, async (req, res) => {
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const { password, role } = req.body || {};
    if (!name || !email || !password)
      return res.status(400).json({ message: 'name, email and password are required' });
    if (!['client', 'freelancer'].includes(role || 'freelancer'))
      return res.status(400).json({ message: 'Choose a valid user role.' });
    if (name.length < 2 || name.length > 60 || typeof password !== 'string' || password.length < 8 || password.length > 128) {
      return res.status(400).json({ message: 'Name must be 2–60 characters and password 8–128 characters.' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ message: 'Enter a valid email address.' });
    if (await User.findOne({ email }))
      return res.status(400).json({ message: 'Email already in use' });

    const bcrypt = require('bcryptjs');
    const user = await User.create({
      name,
      email,
      password:   await bcrypt.hash(password, 10),
      role:       role || 'freelancer',
      isVerified: false,
      status:     'pending',
    });
    scheduleProfileAnalysis(user);
    await writeAudit(req, 'user_created', { targetUserId: user._id, targetEmail: user.email, metadata: { role: user.role } });
    const { password: _, ...out } = user.toObject();
    res.status(201).json(out);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// ── PUT suspend / unsuspend ───────────────────────────────────────────────────
router.put('/users/:userId/suspend', ...adminGuard, validObjectId('userId', 'user'), async (req, res) => {
  try {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (reason.length < 5) return res.status(400).json({ message: 'Provide a reason of at least five characters.' });
    const user = await User.findOne({ _id: req.params.userId, role: { $ne: 'admin' }, status: { $ne: 'removed' } });
    if (!user) return res.status(404).json({ message: 'User not found' });
    if (String(user._id) === String(req.user._id)) return res.status(409).json({ message: 'You cannot suspend your own account.' });
    user.status = 'suspended';
    user.isActive = false;
    user.isSuspended = true;
    user.suspendReason = reason;
    user.suspendedUntil = undefined;
    user.suspensionSource = 'admin';
    await user.save();
    await writeAudit(req, 'user_suspended', { targetUserId: user._id, targetEmail: user.email, reason });
    await notify(user._id, { type: 'account_suspended', data: { reason }, email: true });
    res.json({ message: 'User suspended', user });
  } catch (err) { res.status(500).json({ message: err.message }); }
});

router.put('/users/:userId/unsuspend', ...adminGuard, validObjectId('userId', 'user'), async (req, res) => {
  try {
    const user = await User.findOne({ _id: req.params.userId, role: { $ne: 'admin' }, status: 'suspended' });
    if (!user) return res.status(404).json({ message: 'User not found' });
    user.status = 'active';
    user.isActive = true;
    user.isSuspended = false;
    user.suspendReason = '';
    user.suspendedUntil = undefined;
    user.suspensionSource = undefined;
    await user.save();
    await writeAudit(req, 'user_reactivated', { targetUserId: user._id, targetEmail: user.email });
    await notify(user._id, { type: 'account_reinstated', data: {}, email: true });
    res.json({ message: 'User reactivated', user });
  } catch (err) { res.status(500).json({ message: err.message }); }
});

router.put('/users/:userId/approve', ...adminGuard, validObjectId('userId', 'user'), async (req, res) => {
  try {
    const user = await User.findOne({ _id: req.params.userId, role: { $ne: 'admin' }, status: 'pending' });
    if (!user) return res.status(404).json({ message: 'Pending user not found.' });
    if (!user.isVerified) return res.status(409).json({ message: 'The user must verify their email before approval.' });
    user.status = 'active';
    user.isActive = true;
    await user.save();
    await writeAudit(req, 'user_approved', { targetUserId: user._id, targetEmail: user.email });
    res.json({ message: 'User approved', user });
  } catch (err) {
    console.error('[Admin user approval]', err.message);
    res.status(500).json({ message: 'Could not approve user.' });
  }
});

// ── DELETE ────────────────────────────────────────────────────────────────────
router.delete('/users/:userId', ...adminGuard, validObjectId('userId', 'user'), async (req, res) => {
  try {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (reason.length < 5) return res.status(400).json({ message: 'Provide a removal reason of at least five characters.' });
    const user = await User.findOne({ _id: req.params.userId, role: { $ne: 'admin' }, status: { $ne: 'removed' } });
    if (!user) return res.status(404).json({ message: 'User not found' });
    if (String(user._id) === String(req.user._id)) return res.status(409).json({ message: 'You cannot remove your own account.' });
    user.status = 'removed';
    user.isActive = false;
    user.isSuspended = false;
    user.suspendReason = reason;
    user.suspendedUntil = undefined;
    user.suspensionSource = undefined;
    await user.save();
    await writeAudit(req, 'user_removed', { targetUserId: user._id, targetEmail: user.email, reason });
    await notify(user._id, { type: 'account_removed', data: { reason }, email: true });
    res.json({ message: 'User removed' });
  } catch (err) { res.status(500).json({ message: err.message }); }
});

module.exports = router;