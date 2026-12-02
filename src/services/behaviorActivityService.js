const crypto = require('crypto');
const BehaviorActivity = require('../models/BehaviorActivity');
const { scheduleBehaviorAssessment } = require('./behaviorDetectionService');

function fingerprint(content, userId) {
  if (!content) return null;
  const fingerprintKey = process.env.BEHAVIOR_FINGERPRINT_SECRET || process.env.BEHAVIOR_API_KEY;
  if (!fingerprintKey) {
    throw new Error('Set BEHAVIOR_API_KEY or BEHAVIOR_FINGERPRINT_SECRET to fingerprint content.');
  }
  const normalized = String(content)
    .toLowerCase()
    .replace(/https?:\/\/\S+|www\.\S+/g, '[url]')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized
    ? crypto.createHmac('sha256', fingerprintKey)
      .update(`${String(userId)}:${normalized}`)
      .digest('hex')
    : null;
}

async function recordBehaviorActivity({
  userId,
  userRole,
  eventType,
  targetId = null,
  recipientId = null,
  content = '',
}) {
  const externalLinkDetected = /\b(?:https?:\/\/|www\.)\S+/i.test(String(content));
  const activity = await BehaviorActivity.create({
    userId,
    userRole,
    eventType,
    targetId,
    recipientId,
    externalLinkDetected,
    contentFingerprint: fingerprint(content, userId),
  });
  scheduleBehaviorAssessment(userId);
  return activity;
}

module.exports = { recordBehaviorActivity };
