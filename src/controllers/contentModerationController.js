const mongoose = require('mongoose');
const ModerationRecord = require('../models/ContentModerationRecord');
const User = require('../models/User');
const {
  ModerationActionError,
  activeStrikes,
  submitAppeal,
  performAdminAction,
  resetUserStrikes,
} = require('../services/contentModerationService');

const CONTENT_SOURCES = {
  job: ['job_post'],
  proposal: ['application_cover_letter', 'proposal_cover_letter'],
  review: ['review', 'review_reply'],
  profile: ['profile_bio', 'profile_headline'],
  dispute: ['dispute_reason'],
  change_request: ['change_request_comment', 'change_request_proposed_text', 'change_request_reason'],
  chat_message: ['chat_message'],
};
const APPEAL_STATUSES = ['none', 'pending', 'upheld', 'overturned'];
const HISTORY_LIMIT = 25;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function withAppealStatus(record) {
  return {
    ...record,
    appealStatus: record.appealDecision || (record.appealRequestedAt ? 'pending' : 'none'),
  };
}

function sendError(res, error) {
  if (error instanceof ModerationActionError) {
    return res.status(error.status).json({ message: error.message });
  }
  console.error('[Content moderation] Request failed (%s).', error?.name || 'Error');
  return res.status(500).json({ message: 'Could not complete the moderation request.' });
}

exports.appeal = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.recordId)) {
      return res.status(400).json({ message: 'Invalid moderation record id.' });
    }
    const record = await submitAppeal({
      recordId: req.params.recordId,
      userId: req.user._id,
      reason: req.body?.reason,
    });
    return res.status(201).json({ message: 'Your appeal has been sent for admin review.', recordId: record._id });
  } catch (error) {
    return sendError(res, error);
  }
};

exports.listQueue = async (req, res) => {
  try {
    const allowedStatuses = ['pending_review', 'blocked', 'warned', 'actioned', 'dismissed', 'all'];
    const status = String(req.query.status || 'pending_review');
    if (!allowedStatuses.includes(status)) return res.status(400).json({ message: 'Invalid moderation status filter.' });
    const filter = status === 'all' ? {} : { status };
    const andConditions = [];

    if (req.query.severity !== undefined) {
      if (!['mild', 'severe'].includes(req.query.severity)) {
        return res.status(400).json({ message: 'Invalid severity filter.' });
      }
      filter.severity = req.query.severity;
    }
    if (req.query.category !== undefined) {
      if (!['profanity', 'harassment', 'hate', 'sexual', 'threat'].includes(req.query.category)) {
        return res.status(400).json({ message: 'Invalid moderation category filter.' });
      }
      filter.category = req.query.category;
    }
    if (req.query.contentType !== undefined) {
      const sources = CONTENT_SOURCES[req.query.contentType];
      if (!sources) return res.status(400).json({ message: 'Invalid content type filter.' });
      filter.sourceType = { $in: sources };
    }
    if (req.query.appealStatus !== undefined) {
      if (!APPEAL_STATUSES.includes(req.query.appealStatus)) {
        return res.status(400).json({ message: 'Invalid appeal status filter.' });
      }
      if (req.query.appealStatus === 'pending') {
        andConditions.push({
          $or: [
            { appealDecision: 'pending' },
            { appealRequestedAt: { $exists: true }, appealDecision: { $exists: false } },
          ],
        });
      } else if (req.query.appealStatus === 'none') {
        andConditions.push({
          $or: [
            { appealRequestedAt: { $exists: false } },
            { appealRequestedAt: null },
          ],
        });
      } else {
        filter.appealDecision = req.query.appealStatus;
      }
    }
    if (req.query.search !== undefined) {
      const search = String(req.query.search).trim();
      if (search.length > 100) return res.status(400).json({ message: 'User search must be 100 characters or fewer.' });
      if (search) {
        const expression = new RegExp(escapeRegex(search), 'i');
        const matchingUsers = await User.find({
          $or: [{ name: expression }, { email: expression }],
        }).select('_id').lean();
        filter.user = { $in: matchingUsers.map((user) => user._id) };
      }
    }
    if (req.query.from || req.query.to) {
      const from = req.query.from ? new Date(req.query.from) : null;
      const toValue = req.query.to ? String(req.query.to) : '';
      const to = toValue
        ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(toValue) ? `${toValue}T23:59:59.999Z` : toValue)
        : null;
      if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) {
        return res.status(400).json({ message: 'Date filters must be valid dates.' });
      }
      filter.createdAt = {};
      if (from) filter.createdAt.$gte = from;
      if (to) filter.createdAt.$lte = to;
    }
    if (andConditions.length) filter.$and = andConditions;

    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    const [rows, total] = await Promise.all([
      ModerationRecord.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate('user', 'name role status suspendedUntil suspensionSource moderationStrikes')
        .lean(),
      ModerationRecord.countDocuments(filter),
    ]);
    const records = rows.map((record) => {
      const user = record.user || {};
      const strikeCount = activeStrikes(user.moderationStrikes || []).length;
      const safeUser = {
        _id: user._id,
        name: user.name,
        role: user.role,
        status: user.status,
        suspendedUntil: user.suspendedUntil,
      };
      return { ...withAppealStatus(record), user: safeUser, strikeCount };
    });
    return res.json({ records, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
  } catch (error) {
    return sendError(res, error);
  }
};

exports.summary = async (_req, res) => {
  try {
    const now = new Date();
    const weekStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const [openItems, appealsPending, strikesLastSevenDays, activeSuspensions] = await Promise.all([
      ModerationRecord.countDocuments({ status: { $in: ['pending_review', 'blocked'] } }),
      ModerationRecord.countDocuments({
        $or: [
          { appealDecision: 'pending' },
          { appealRequestedAt: { $exists: true }, appealDecision: { $exists: false } },
        ],
      }),
      ModerationRecord.countDocuments({ strikeNumber: { $gt: 0 }, createdAt: { $gte: weekStart } }),
      User.countDocuments({
        role: { $ne: 'admin' },
        status: 'suspended',
        suspensionSource: 'moderation',
        suspendedUntil: { $gt: now },
      }),
    ]);
    return res.json({ openItems, appealsPending, strikesLastSevenDays, activeSuspensions });
  } catch (error) {
    return sendError(res, error);
  }
};

exports.getRecord = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.recordId)) {
      return res.status(400).json({ message: 'Invalid moderation record id.' });
    }
    const record = await ModerationRecord.findById(req.params.recordId)
      .populate('user', 'name role status suspendedUntil suspensionSource moderationStrikes')
      .lean();
    if (!record) return res.status(404).json({ message: 'Moderation record not found.' });
    const user = record.user || {};
    const userId = user._id || record.user;
    const [history, strikes] = await Promise.all([
      ModerationRecord.find({ user: userId })
        .sort({ createdAt: -1 })
        .limit(HISTORY_LIMIT)
        .select('_id sourceType excerpt category severity detectedBy status strikeNumber appealRequestedAt appealDecision createdAt reviewedAt reviewAction')
        .lean(),
      Promise.resolve(user.moderationStrikes || []),
    ]);
    const active = new Set(activeStrikes(strikes).map((strike) => String(strike.record)));
    const decayDays = Number.parseInt(process.env.CONTENT_MODERATION_STRIKE_DECAY_DAYS, 10);
    const expiryWindow = (Number.isInteger(decayDays) && decayDays > 0 ? decayDays : 90) * 24 * 60 * 60 * 1000;
    const safeStrikes = strikes.map((strike) => ({
      recordId: strike.record,
      issuedAt: strike.issuedAt,
      expiresAt: new Date(new Date(strike.issuedAt).getTime() + expiryWindow),
      active: active.has(String(strike.record)),
    }));
    const { moderationStrikes, suspensionSource, ...safeUser } = user;
    return res.json({
      record: withAppealStatus({
        ...record,
        user: { _id: userId, name: user.name, role: user.role },
      }),
      user: {
        ...safeUser,
        strikeCount: active.size,
        strikes: safeStrikes,
        suspendedUntil: safeUser.suspendedUntil || null,
      },
      history: history.map(withAppealStatus),
    });
  } catch (error) {
    return sendError(res, error);
  }
};

exports.getMyRecord = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.recordId)) {
      return res.status(400).json({ message: 'Invalid moderation record id.' });
    }
    const record = await ModerationRecord.findOne({
      _id: req.params.recordId,
      user: req.user._id,
    })
      .select('_id category severity status strikeNumber appealRequestedAt appealDecision createdAt')
      .lean();
    if (!record) return res.status(404).json({ message: 'Moderation record not found.' });
    const appealStatus = record.appealDecision || (record.appealRequestedAt ? 'pending' : 'none');
    return res.json({
      record: {
        _id: record._id,
        category: record.category,
        severity: record.severity,
        status: record.status,
        strikeNumber: record.strikeNumber,
        createdAt: record.createdAt,
        appealStatus,
      },
    });
  } catch (error) {
    return sendError(res, error);
  }
};

exports.adminAction = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.recordId)) {
      return res.status(400).json({ message: 'Invalid moderation record id.' });
    }
    const result = await performAdminAction({
      recordId: req.params.recordId,
      adminId: req.user._id,
      action: req.body?.action,
      reason: req.body?.reason,
      durationDays: req.body?.durationDays,
      permanent: req.body?.permanent,
      confirmPermanent: req.body?.confirmPermanent,
    });
    return res.json({
      message: 'Moderation action completed.',
      record: result.record,
      user: { _id: result.user._id, status: result.user.status, suspendedUntil: result.user.suspendedUntil },
    });
  } catch (error) {
    return sendError(res, error);
  }
};

exports.resetStrikes = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.userId)) {
      return res.status(400).json({ message: 'Invalid user id.' });
    }
    const result = await resetUserStrikes({
      userId: req.params.userId,
      adminId: req.user._id,
      reason: req.body?.reason,
    });
    return res.json({ message: 'User strikes reset.', removedCount: result.removedCount });
  } catch (error) {
    return sendError(res, error);
  }
};
