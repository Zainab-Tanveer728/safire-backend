const User = require('../models/User');
const ModerationRecord = require('../models/ContentModerationRecord');
const AdminAuditLog = require('../models/AdminAuditLog');
const TERMS = require('../data/contentModerationTerms');
const { notify, notifyAdmins } = require('./notificationService');

const MAX_CONTENT_LENGTH = 20000;
const DAY_MS = 24 * 60 * 60 * 1000;
const GUIDELINES = 'Keep messages respectful and free of abuse, hate, sexual harassment, and threats. You may appeal a moderation decision for admin review.';
const CATEGORY_NAMES = ['profanity', 'harassment', 'hate', 'sexual', 'threat'];
const SEVERITIES = ['mild', 'severe', 'none'];
const SOURCES = [
  'chat_message',
  'application_cover_letter',
  'proposal_cover_letter',
  'job_post',
  'review',
  'review_reply',
  'profile_bio',
  'profile_headline',
  'dispute_reason',
  'change_request_comment',
  'change_request_proposed_text',
  'change_request_reason',
];
const UNICODE_MAP = {
  '@': 'a', '$': 's', '0': 'o', '1': 'i', '|': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b',
  'а': 'a', 'в': 'b', 'е': 'e', 'к': 'k', 'м': 'm', 'н': 'h', 'о': 'o', 'р': 'p', 'с': 'c', 'т': 't', 'у': 'y', 'х': 'x', 'і': 'i',
  'α': 'a', 'ε': 'e', 'ι': 'i', 'κ': 'k', 'ο': 'o', 'ρ': 'p', 'τ': 't',
};
const rateWindows = new Map();

class ModerationActionError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

class ModerationPersistenceError extends Error {
  constructor() {
    super('Could not persist the moderation decision.');
    this.name = 'ModerationPersistenceError';
  }
}

function positiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeText(text) {
  return Array.from(String(text || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase())
    .map((character) => UNICODE_MAP[character] || character)
    .join('');
}

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesWholeTerm(text, term) {
  const normalizedTerm = normalizeText(term).trim();
  if (!normalizedTerm) return false;
  const separator = '[\\p{P}\\p{S}\\s]*';
  const phrase = normalizedTerm.split(/\s+/u).filter(Boolean).map((part) =>
    Array.from(part).map((character) =>
      `(?:${escapeRegex(character)})+(?:${separator}(?:${escapeRegex(character)})+)*`
    ).join(separator)
  ).join('[\\p{P}\\p{S}\\s]+');
  const expression = new RegExp(`(?<![\\p{L}\\p{N}])${phrase}(?![\\p{L}\\p{N}])`, 'iu');
  return expression.test(normalizeText(text));
}

function normalizeForAllowlist(text) {
  return normalizeText(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function hasConfiguredTerms(terms = TERMS) {
  return CATEGORY_NAMES.some((category) =>
    ['english', 'romanUrdu'].some((language) => (terms[category]?.[language] || []).length > 0)
  );
}

function findLocalViolation(text, terms = TERMS, sourceType) {
  const normalizedText = normalizeForAllowlist(text);
  if (terms.allowlist.some((phrase) => normalizedText === normalizeForAllowlist(phrase))) return null;

  for (const category of CATEGORY_NAMES) {
    const definition = terms[category] || {};
    for (const language of ['english', 'romanUrdu']) {
      for (const term of definition[language] || []) {
        if (matchesWholeTerm(text, term)) {
          const technicalExemption = sourceType === 'change_request_proposed_text'
            && (terms.technicalAllowlist || []).some((technicalTerm) =>
              normalizeForAllowlist(technicalTerm) === normalizeForAllowlist(term)
              && matchesWholeTerm(text, technicalTerm)
            );
          if (technicalExemption) continue;
          return { category, severity: definition.severity };
        }
      }
    }
  }
  return null;
}

function validateVerdict(verdict) {
  if (!verdict || typeof verdict !== 'object' || Array.isArray(verdict)) return false;
  const keys = Object.keys(verdict).sort();
  if (keys.length !== 3 || keys[0] !== 'category' || keys[1] !== 'reason' || keys[2] !== 'severity') return false;
  if (![...CATEGORY_NAMES, 'none'].includes(verdict.category) || !SEVERITIES.includes(verdict.severity)) return false;
  if (typeof verdict.reason !== 'string' || verdict.reason.trim().length < 1 || verdict.reason.length > 240) return false;
  if ((verdict.category === 'none') !== (verdict.severity === 'none')) return false;
  if (['harassment', 'hate', 'sexual', 'threat'].includes(verdict.category) && verdict.severity !== 'severe') return false;
  if (verdict.severity === 'mild' && verdict.category !== 'profanity') return false;
  return true;
}

function clearUserRateLimits() {
  rateWindows.clear();
}

async function requestGeminiVerdict(text, sourceType, userId) {
  const baseUrl = (process.env.AI_SERVICE_URL || 'http://localhost:8001').replace(/\/+$/, '');
  const apiKey = process.env.AI_API_KEY;
  if (!apiKey) throw new Error('AI moderation service key is not configured.');

  const controller = new AbortController();
  const timeoutMs = positiveInt(process.env.CONTENT_MODERATION_AI_TIMEOUT_MS, 120000);
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${baseUrl}/content-moderation/classify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [process.env.AI_API_KEY_HEADER || 'X-API-Key']: apiKey,
        'X-Moderation-Caller': String(userId),
      },
      signal: controller.signal,
      body: JSON.stringify({ text, source_type: sourceType }),
    });
    if (!response.ok) throw new Error(`AI moderation returned HTTP ${response.status}.`);
    const verdict = await response.json();
    if (!validateVerdict(verdict)) throw new Error('AI moderation returned an invalid verdict.');
    return verdict;
  } finally {
    clearTimeout(timeout);
  }
}

function consumeUserRateLimit(userId, now = Date.now()) {
  const key = String(userId);
  const windowMs = 60 * 1000;
  const cutoff = now - windowMs;
  for (const [userKey, timestamps] of rateWindows) {
    const active = timestamps.filter((timestamp) => timestamp > cutoff);
    if (active.length) rateWindows.set(userKey, active);
    else rateWindows.delete(userKey);
  }
  const timestamps = rateWindows.get(key) || [];
  const limit = positiveInt(process.env.CONTENT_MODERATION_USER_RATE_LIMIT_PER_MINUTE, 60);
  if (timestamps.length >= limit) return false;
  timestamps.push(now);
  rateWindows.set(key, timestamps);
  return true;
}

function sanitizeAiReason(reason, sourceText, category) {
  let safeReason = String(reason || '')
    .replace(/["'“”‘’]/gu, ' ')
    .replace(/[\r\n\t]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  const sourceTerms = [...new Set(normalizeForAllowlist(sourceText).split(/\s+/u).filter((term) => term.length >= 3))]
    .sort((left, right) => right.length - left.length);

  for (const term of sourceTerms) {
    const expression = Array.from(term)
      .map(escapeRegex)
      .join('[\\p{P}\\p{S}\\s]*');
    safeReason = safeReason.replace(
      new RegExp(`(?<![\\p{L}\\p{N}])${expression}(?![\\p{L}\\p{N}])`, 'giu'),
      '[redacted wording]',
    );
  }

  safeReason = safeReason.replace(/\s+/gu, ' ').replace(/^[,;:. -]+|[,;:. -]+$/gu, '').trim();
  if (!safeReason || /^\[redacted wording\](?:\s*\[redacted wording\])*$/u.test(safeReason)) {
    safeReason = `Potential ${category} content was detected; the submission is blocked for review.`;
  }
  return Array.from(safeReason).slice(0, 200).join('');
}

function chooseViolation(localViolation, aiVerdict, sourceText = '') {
  const aiViolation = aiVerdict && aiVerdict.severity !== 'none'
    ? {
      category: aiVerdict.category,
      severity: aiVerdict.severity,
      aiReason: sanitizeAiReason(aiVerdict.reason, sourceText, aiVerdict.category),
    }
    : null;
  if (!localViolation) return aiViolation ? { ...aiViolation, detectedBy: 'gemini' } : null;
  if (!aiViolation) return { ...localViolation, detectedBy: 'local' };

  const rank = { mild: 1, severe: 2 };
  const aiChosen = rank[aiViolation.severity] >= rank[localViolation.severity];
  const chosen = aiChosen ? aiViolation : localViolation;
  return { ...chosen, detectedBy: 'both' };
}

async function evaluateText({ text, sourceType, userId, terms = TERMS, classify = requestGeminiVerdict }) {
  const rawText = typeof text === 'string' ? text : '';
  if (Array.from(rawText).length > MAX_CONTENT_LENGTH) {
    return {
      allowed: false,
      status: 413,
      body: { message: 'This text is too long to check. Please shorten it to 20,000 characters or fewer.' },
    };
  }
  const value = rawText.trim();
  if (!value) return { allowed: true };
  if (!SOURCES.includes(sourceType)) {
    throw new TypeError('Unsupported content moderation source.');
  }

  const localViolation = findLocalViolation(value, terms, sourceType);
  const runGemini = !localViolation || localViolation.severity === 'mild' || !hasConfiguredTerms(terms);
  let aiVerdict = null;
  let aiFailed = false;
  if (runGemini) {
    if (!consumeUserRateLimit(userId)) {
      if (localViolation) {
        return { allowed: false, violation: { ...localViolation, detectedBy: 'local_fallback' } };
      }
      return {
        allowed: false,
        status: 429,
        body: { message: 'Please wait a moment before submitting more content.' },
      };
    }
    try {
      aiVerdict = await classify(value, sourceType, userId);
    } catch (error) {
      aiFailed = true;
      console.warn('[Content moderation] Layer 2 failed for %s (%s).', sourceType, error?.name || 'Error');
    }
  }

  const violation = chooseViolation(localViolation, aiVerdict, value);
  if (!violation) return { allowed: true, layer2Failed: aiFailed };
  if (aiFailed && localViolation) violation.detectedBy = 'local_fallback';
  return { allowed: false, violation, layer2Failed: aiFailed };
}

function activeStrikes(strikes = [], now = new Date()) {
  const decayDays = positiveInt(process.env.CONTENT_MODERATION_STRIKE_DECAY_DAYS, 90);
  const cutoff = new Date(now.getTime() - decayDays * DAY_MS);
  return strikes.filter((strike) => new Date(strike.issuedAt) >= cutoff);
}

async function removeStrikeForRecord(userId, recordId, now = new Date()) {
  const decayDays = positiveInt(process.env.CONTENT_MODERATION_STRIKE_DECAY_DAYS, 90);
  const cutoff = new Date(now.getTime() - decayDays * DAY_MS);
  return User.findOneAndUpdate(
    { _id: userId, role: { $ne: 'admin' } },
    [
      {
        $set: {
          moderationStrikes: {
            $filter: {
              input: { $ifNull: ['$moderationStrikes', []] },
              as: 'strike',
              cond: {
                $and: [
                  { $gte: ['$$strike.issuedAt', cutoff] },
                  { $ne: ['$$strike.record', recordId] },
                ],
              },
            },
          },
        },
      },
      { $set: { moderationStrikeCount: { $size: '$moderationStrikes' } } },
    ],
    { returnDocument: 'after' },
  );
}

function makeBlockedBody(record, strikeCount, suspendedUntil) {
  const message = suspendedUntil
    ? `Your account is temporarily suspended until ${suspendedUntil.toISOString()}. Please review the Community Guidelines.`
    : strikeCount === 0
      ? 'This content could not be posted because it may violate our Community Guidelines.'
    : strikeCount === 2
      ? 'This content could not be posted because it may violate our Community Guidelines. This is your final warning; the item has been sent for admin review.'
      : strikeCount > 2
        ? 'This content could not be posted because it may violate our Community Guidelines. The item has been sent for admin review.'
        : 'This content could not be posted because it may violate our Community Guidelines. A warning has been recorded.';
  return {
    message,
    moderation: {
      recordId: record._id,
      category: record.category,
      strikeCount,
      severity: record.severity,
      appealAvailable: true,
      guidelines: GUIDELINES,
      suspendedUntil: suspendedUntil || undefined,
      suspensionSource: suspendedUntil ? 'moderation' : undefined,
    },
  };
}

async function writeAuditEntry({ actorType = 'system', actorId, adminId, action, targetUserId, reason, metadata }) {
  return AdminAuditLog.create({
    actorType,
    actorId,
    adminId,
    action,
    targetUserId,
    reason,
    metadata,
  });
}

async function recordViolation({ userId, sourceType, sourceId, text, violation, now = new Date() }) {
  const user = await User.findById(userId);
  if (!user) throw new Error('Moderation target user no longer exists.');

  const isAdmin = user.role === 'admin';
  const strikes = activeStrikes(user.moderationStrikes || [], now);
  const initialStrikeNumber = isAdmin ? 0 : strikes.length + 1;
  const needsReview = violation.severity === 'severe' || (!isAdmin && initialStrikeNumber >= 2);
  const record = new ModerationRecord({
    user: user._id,
    sourceType,
    sourceId,
    excerpt: Array.from(text).slice(0, 240).join(''),
    category: violation.category,
    severity: violation.severity,
    detectedBy: violation.detectedBy,
    aiReason: violation.aiReason,
    status: needsReview ? 'pending_review' : 'blocked',
    strikeNumber: initialStrikeNumber,
  });
  await record.save();

  if (isAdmin) {
    await writeAuditEntry({
      action: 'content_moderation_admin_exempt',
      targetUserId: user._id,
      reason: 'Content was blocked without issuing an admin account a strike.',
      metadata: { moderationRecordId: record._id, sourceType, severity: violation.severity },
    });
    return { record, strikeCount: 0, suspendedUntil: null };
  }

  const decayDays = positiveInt(process.env.CONTENT_MODERATION_STRIKE_DECAY_DAYS, 90);
  const cutoff = new Date(now.getTime() - decayDays * DAY_MS);
  const activeStrikesExpression = {
    $filter: {
      input: { $ifNull: ['$moderationStrikes', []] },
      as: 'strike',
      cond: { $gte: ['$$strike.issuedAt', cutoff] },
    },
  };
  const appendedStrikesExpression = {
    $concatArrays: [
      activeStrikesExpression,
      [{
        record: record._id,
        issuedAt: now,
        category: violation.category,
        severity: violation.severity,
      }],
    ],
  };
  const suspensionDays = positiveInt(process.env.CONTENT_MODERATION_SUSPENSION_DAYS, 7);
  const suspensionExpiry = new Date(now.getTime() + suspensionDays * DAY_MS);
  const createsSuspension = {
    $and: [
      { $eq: ['$moderationStrikeCount', 3] },
      { $ne: ['$status', 'suspended'] },
    ],
  };

  let updatedUser;
  try {
    updatedUser = await User.findOneAndUpdate(
      { _id: user._id, role: { $ne: 'admin' } },
      [
        {
          $set: {
            moderationStrikes: appendedStrikesExpression,
            moderationStrikeCount: { $size: appendedStrikesExpression },
          },
        },
        {
          $set: {
            status: { $cond: [createsSuspension, 'suspended', '$status'] },
            isSuspended: { $cond: [createsSuspension, true, '$isSuspended'] },
            isActive: { $cond: [createsSuspension, false, '$isActive'] },
            suspendReason: {
              $cond: [
                createsSuspension,
                'Temporary suspension after repeated Community Guidelines violations.',
                '$suspendReason',
              ],
            },
            suspendedUntil: { $cond: [createsSuspension, suspensionExpiry, '$suspendedUntil'] },
            suspensionSource: { $cond: [createsSuspension, 'moderation', '$suspensionSource'] },
          },
        },
      ],
      { returnDocument: 'after' },
    );
  } catch (error) {
    try {
      await record.deleteOne();
    } catch (cleanupError) {
      console.error('[Content moderation] Could not roll back an incomplete moderation record.');
    }
    throw error;
  }
  if (!updatedUser) {
    await record.deleteOne();
    throw new Error('Moderation target user changed before the strike could be recorded.');
  }

  const strikeNumber = updatedUser.moderationStrikeCount;
  record.strikeNumber = strikeNumber;
  record.status = violation.severity === 'severe' || strikeNumber >= 2 ? 'pending_review' : 'blocked';
  await record.save();
  const nextStrikes = updatedUser.moderationStrikes || [];
  const suspendedUntil = updatedUser.suspensionSource === 'moderation' && updatedUser.suspendedUntil
    ? new Date(updatedUser.suspendedUntil)
    : null;
  const needsReviewAfterUpdate = violation.severity === 'severe' || strikeNumber >= 2;

  const genericReason = `Content moderation detected ${violation.severity} ${violation.category} content.`;
  await writeAuditEntry({ action: 'content_moderation_strike_issued', targetUserId: updatedUser._id, reason: genericReason, metadata: {
    moderationRecordId: record._id,
    sourceType,
    strikeNumber,
    severity: violation.severity,
    detectedBy: violation.detectedBy,
  } });
  await writeAuditEntry({ action: 'content_moderation_warning_sent', targetUserId: updatedUser._id, reason: 'Community Guidelines warning sent.', metadata: {
    moderationRecordId: record._id,
    strikeNumber,
  } });
  if (needsReviewAfterUpdate) {
    await writeAuditEntry({ action: 'content_moderation_review_created', targetUserId: updatedUser._id, reason: 'Content moderation item added to admin review.', metadata: {
      moderationRecordId: record._id,
      sourceType,
      severity: violation.severity,
    } });
  }
  if (suspendedUntil) {
    await writeAuditEntry({ action: 'content_moderation_suspended', targetUserId: updatedUser._id, reason: genericReason, metadata: {
      moderationRecordId: record._id,
      suspendedUntil,
    } });
  }

  if (suspendedUntil) {
    const reason = `Temporary suspension after repeated Community Guidelines violations. Ends ${suspendedUntil.toISOString()}.`;
    await notify(updatedUser._id, {
      type: 'content_moderation_suspension_started',
      data: { reason, endsAt: suspendedUntil.toISOString(), recordId: String(record._id), strikeCount: strikeNumber },
      email: true,
    });
  } else {
    await notify(updatedUser._id, {
      type: strikeNumber === 2 ? 'content_moderation_final_warning' : 'content_moderation_warning',
      data: { strikeCount: strikeNumber, recordId: String(record._id) },
    });
  }
  if (needsReviewAfterUpdate) {
    await notifyAdmins({
      type: 'moderation_review_required',
      data: { recordId: String(record._id), severity: violation.severity, sourceType },
    });
  }

  return { record, strikeCount: nextStrikes.length, suspendedUntil };
}

async function moderateContent(input) {
  const evaluated = await evaluateText(input);
  if (evaluated.allowed || evaluated.status) return evaluated;
  let saved;
  try {
    saved = await recordViolation({ ...input, violation: evaluated.violation });
  } catch (error) {
    console.error('[Content moderation] Could not persist a decision (%s).', error?.name || 'Error');
    throw new ModerationPersistenceError();
  }
  return {
    allowed: false,
    status: saved.suspendedUntil ? 403 : 400,
    body: makeBlockedBody(saved.record, saved.strikeCount, saved.suspendedUntil),
  };
}

function respondToModeration(res, result) {
  if (result.allowed) return false;
  res.status(result.status).json(result.body);
  return true;
}

async function clearExpiredSuspension(user, now = new Date()) {
  if (
    user.role === 'admin'
    || user.status !== 'suspended'
    || user.suspensionSource !== 'moderation'
    || !user.suspendedUntil
    || new Date(user.suspendedUntil) > now
  ) return user;
  const updated = await User.findOneAndUpdate(
    {
      _id: user._id,
      role: { $ne: 'admin' },
      status: 'suspended',
      suspensionSource: 'moderation',
      suspendedUntil: { $lte: now },
    },
    {
      $set: { status: 'active', isActive: true, isSuspended: false, suspendReason: '' },
      $unset: { suspendedUntil: 1, suspensionSource: 1 },
    },
    { returnDocument: 'after' },
  ).select('-password');
  if (!updated) return User.findById(user._id).select('-password');
  const latestStrike = (user.moderationStrikes || []).slice(-1)[0];
  await notify(updated._id, {
    type: 'content_moderation_suspension_ended',
    data: { recordId: latestStrike?.record ? String(latestStrike.record) : undefined },
    email: true,
  });
  return updated;
}

async function submitAppeal({ recordId, userId, reason }) {
  if (reason !== undefined && (typeof reason !== 'string' || reason.trim().length > 1000)) {
    throw new ModerationActionError(400, 'An appeal note must be 1,000 characters or fewer.');
  }

  const record = await ModerationRecord.findOne({ _id: recordId, user: userId });
  if (!record) throw new ModerationActionError(404, 'Moderation record not found.');
  if (record.status === 'dismissed') throw new ModerationActionError(409, 'This decision has already been dismissed.');
  if (record.appealRequestedAt) throw new ModerationActionError(409, 'You have already appealed this moderation decision.');

  const updatedRecord = await ModerationRecord.findOneAndUpdate(
    {
      _id: recordId,
      user: userId,
      status: { $ne: 'dismissed' },
      $or: [{ appealRequestedAt: { $exists: false } }, { appealRequestedAt: null }],
    },
    {
      $set: {
        appealRequestedAt: new Date(),
        appealReason: typeof reason === 'string' ? reason.trim() : undefined,
        appealDecision: 'pending',
        status: 'pending_review',
      },
    },
    { returnDocument: 'after' },
  );
  if (!updatedRecord) {
    throw new ModerationActionError(409, 'You have already appealed this moderation decision.');
  }
  await writeAuditEntry({
    actorType: 'user',
    actorId: userId,
    action: 'content_moderation_appeal_submitted',
    targetUserId: userId,
    reason: 'User requested review of a content moderation decision.',
    metadata: { moderationRecordId: record._id },
  });
  await notify(userId, {
    type: 'content_moderation_appeal_received',
    data: { recordId: String(updatedRecord._id) },
  });
  await notifyAdmins({
    type: 'moderation_review_required',
    data: { recordId: String(updatedRecord._id), severity: updatedRecord.severity, sourceType: updatedRecord.sourceType, appeal: true },
  });
  return updatedRecord;
}

async function performAdminAction({ recordId, adminId, action, reason, durationDays, permanent, confirmPermanent }) {
  const validActions = ['dismiss', 'warn', 'suspend', 'reactivate', 'remove', 'uphold_appeal', 'overturn_appeal'];
  if (!validActions.includes(action)) throw new ModerationActionError(400, 'Choose a valid moderation action.');
  const record = await ModerationRecord.findById(recordId);
  if (!record) throw new ModerationActionError(404, 'Moderation record not found.');
  let user = await User.findById(record.user);
  if (!user || user.role === 'admin') throw new ModerationActionError(404, 'User not found.');
  if (record.status === 'dismissed' && action !== 'reactivate') {
    throw new ModerationActionError(409, 'This moderation item has already been dismissed.');
  }

  const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 500) : '';
  let auditAction;
  let auditReason = cleanReason;
  let metadata = { moderationRecordId: record._id, strikeNumber: record.strikeNumber };
  const now = new Date();
  const appealPending = Boolean(
    record.appealRequestedAt && (!record.appealDecision || record.appealDecision === 'pending')
  );

  if (action === 'uphold_appeal' || action === 'overturn_appeal') {
    if (!appealPending) throw new ModerationActionError(409, 'This record has no pending appeal.');
    const overturned = action === 'overturn_appeal';
    if (overturned) {
      user = await removeStrikeForRecord(user._id, record._id, now);
      if (!user) throw new ModerationActionError(404, 'User not found.');
    }
    record.appealDecision = overturned ? 'overturned' : 'upheld';
    record.status = overturned ? 'dismissed' : 'actioned';
    auditAction = overturned ? 'content_moderation_appeal_overturned' : 'content_moderation_appeal_upheld';
    auditReason = cleanReason || (overturned
      ? 'Admin overturned the moderation decision after appeal.'
      : 'Admin upheld the moderation decision after appeal.');
    metadata = { ...metadata, strikeRemoved: overturned };
    await notify(user._id, {
      type: 'content_moderation_appeal_result',
      data: {
        recordId: String(record._id),
        outcome: record.appealDecision,
        strikeCount: user.moderationStrikeCount || 0,
      },
    });
  } else if (action === 'dismiss') {
    user = await removeStrikeForRecord(user._id, record._id, now);
    if (!user) throw new ModerationActionError(404, 'User not found.');
    record.status = 'dismissed';
    if (appealPending) record.appealDecision = 'overturned';
    auditAction = 'content_moderation_dismissed';
    auditReason = cleanReason || 'Admin dismissed this item as a false positive.';
    metadata.strikeRemoved = true;
    await notify(user._id, {
      type: appealPending ? 'content_moderation_appeal_result' : 'content_moderation_dismissed',
      data: {
        recordId: String(record._id),
        outcome: 'overturned',
        strikeCount: user.moderationStrikeCount || 0,
      },
    });
  } else if (action === 'warn') {
    if (record.status === 'warned') throw new ModerationActionError(409, 'A warning has already been sent for this item.');
    record.status = 'warned';
    auditAction = 'content_moderation_admin_warning';
    auditReason = cleanReason || 'Admin sent a Community Guidelines reminder.';
    await notify(user._id, {
      type: 'content_moderation_admin_warning',
      data: { recordId: String(record._id) },
    });
  } else if (action === 'suspend') {
    if (user.status === 'removed') throw new ModerationActionError(409, 'A removed account cannot be suspended.');
    if (cleanReason.length < 5) throw new ModerationActionError(400, 'Provide a suspension reason of at least five characters.');
    if (permanent === true && confirmPermanent !== true) {
      throw new ModerationActionError(400, 'Confirm the permanent suspension before continuing.');
    }
    const defaultDays = positiveInt(process.env.CONTENT_MODERATION_SUSPENSION_DAYS, 7);
    const days = durationDays === undefined ? defaultDays : Number(durationDays);
    if (permanent !== true && (!Number.isInteger(days) || days < 1 || days > 365)) {
      throw new ModerationActionError(400, 'A temporary suspension must be between 1 and 365 days.');
    }
    user.status = 'suspended';
    user.isActive = false;
    user.isSuspended = true;
    user.suspendReason = cleanReason;
    user.suspendedUntil = permanent === true ? undefined : new Date(now.getTime() + days * DAY_MS);
    user.suspensionSource = 'admin';
    await user.save();
    record.status = 'actioned';
    auditAction = 'content_moderation_admin_suspended';
    metadata = { ...metadata, suspendedUntil: user.suspendedUntil || null, permanent: permanent === true };
    await notify(user._id, {
      type: 'account_suspended',
      data: { reason: cleanReason, endsAt: user.suspendedUntil?.toISOString() },
      email: true,
    });
  } else if (action === 'reactivate') {
    if (user.status !== 'suspended') throw new ModerationActionError(409, 'This account is not suspended.');
    user.status = 'active';
    user.isActive = true;
    user.isSuspended = false;
    user.suspendReason = '';
    user.suspendedUntil = undefined;
    user.suspensionSource = undefined;
    await user.save();
    record.status = 'actioned';
    auditAction = 'content_moderation_admin_reactivated';
    await notify(user._id, { type: 'account_reinstated', data: {}, email: true });
  } else {
    if (user.status === 'removed') throw new ModerationActionError(409, 'This account has already been removed.');
    if (cleanReason.length < 5) throw new ModerationActionError(400, 'Provide a removal reason of at least five characters.');
    if (confirmPermanent !== true) throw new ModerationActionError(400, 'Confirm the permanent account removal before continuing.');
    user.status = 'removed';
    user.isActive = false;
    user.isSuspended = false;
    user.suspendReason = cleanReason;
    user.suspendedUntil = undefined;
    user.suspensionSource = undefined;
    await user.save();
    record.status = 'actioned';
    auditAction = 'content_moderation_admin_removed';
    await notify(user._id, {
      type: 'account_removed',
      data: { reason: cleanReason, recordId: String(record._id) },
      email: true,
    });
  }

  record.reviewedBy = adminId;
  record.reviewedAt = now;
  record.reviewAction = action;
  await record.save();
  await writeAuditEntry({
    actorType: 'admin',
    actorId: adminId,
    adminId,
    action: auditAction,
    targetUserId: user._id,
    reason: auditReason,
    metadata,
  });
  return { record, user };
}

async function resetUserStrikes({ userId, adminId, reason }) {
  const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 500) : '';
  if (cleanReason.length < 5) throw new ModerationActionError(400, 'Provide a reason of at least five characters.');
  const user = await User.findOneAndUpdate(
    { _id: userId, role: { $ne: 'admin' } },
    { $set: { moderationStrikes: [], moderationStrikeCount: 0 } },
    { returnDocument: 'before' },
  );
  if (!user) throw new ModerationActionError(404, 'User not found.');
  const removedCount = (user.moderationStrikes || []).length;
  await writeAuditEntry({
    actorType: 'admin',
    actorId: adminId,
    adminId,
    action: 'content_moderation_strikes_reset',
    targetUserId: user._id,
    reason: cleanReason,
    metadata: { removedCount },
  });
  await notify(user._id, { type: 'content_moderation_strikes_reset', data: {} });
  return { user, removedCount };
}

module.exports = {
  MAX_CONTENT_LENGTH,
  GUIDELINES,
  ModerationActionError,
  ModerationPersistenceError,
  normalizeText,
  matchesWholeTerm,
  findLocalViolation,
  validateVerdict,
  chooseViolation,
  sanitizeAiReason,
  evaluateText,
  activeStrikes,
  moderateContent,
  respondToModeration,
  clearExpiredSuspension,
  consumeUserRateLimit,
  clearUserRateLimits,
  submitAppeal,
  performAdminAction,
  resetUserStrikes,
};
