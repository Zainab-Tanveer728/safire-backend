const axios = require('axios');
const BehaviorAnalysis = require('../models/BehaviorAnalysis');
const { notifyAdmins } = require('./notificationService');
const { buildBehaviorFeatures } = require('./behaviorFeatureService');

const pendingAssessments = new Map();
const pendingRetries = new Map();
const assessmentsInFlight = new Set();
const assessmentQueued = new Set();
const OPEN_ALERT_STATUSES = ['NEEDS_REVIEW', 'UNDER_REVIEW'];
const MAX_GROQ_RETRIES = 2;
let warnedMissingConfiguration = false;

async function assessUserBehavior(userId, retryAnalysisId = null, retryAttempt = 0) {
  const aiUrl = process.env.BEHAVIOR_AI_URL;
  const apiKey = process.env.BEHAVIOR_API_KEY;
  if (!aiUrl || !apiKey) {
    throw new Error('Set BEHAVIOR_AI_URL and BEHAVIOR_API_KEY to enable behavior analysis.');
  }

  const { userRole, features } = await buildBehaviorFeatures(userId);
  const response = await axios.post(
    `${aiUrl.replace(/\/+$/, '')}/api/behavior/analyze`,
    { userId: String(userId), userRole, features },
    {
      headers: { 'X-Behavior-Api-Key': apiKey },
      timeout: 10000,
    },
  );
  const result = response.data;
  if (result.mode === 'insufficient_data') return null;

  const existing = retryAnalysisId
    ? await BehaviorAnalysis.findOne({
      _id: retryAnalysisId,
      analysisStatus: 'partial',
      status: { $in: ['PENDING_AI', ...OPEN_ALERT_STATUSES] },
    })
    : null;
  if (retryAnalysisId && !existing) return null;
  const wasAlreadyReviewAlert = existing && OPEN_ALERT_STATUSES.includes(existing.status);

  const nextStatus = result.isSuspicious
    ? 'NEEDS_REVIEW'
    : result.analysisStatus === 'partial'
      ? 'PENDING_AI'
      : 'NORMAL';

  let analysis;
  if (existing) {
    existing.set({
      userRole,
      features,
      isAnomaly: result.isAnomaly,
      isSuspicious: result.isSuspicious,
      riskLevel: result.riskLevel,
      rawAnomalyScore: result.rawAnomalyScore,
      evidence: result.evidence,
      reasons: result.reasons,
      explanation: result.explanation,
      recommendation: result.recommendation,
      detectionMethods: result.detectionMethods,
      analysisStatus: result.analysisStatus,
      groqStatus: result.groqStatus,
      modelName: result.model,
      modelVersion: result.modelVersion,
      mode: result.mode,
    });
    if (existing.status === 'PENDING_AI' || result.isSuspicious) {
      existing.status = nextStatus;
    }
    analysis = await existing.save();
  } else {
    analysis = await BehaviorAnalysis.create({
      userId,
      userRole,
      features,
      isAnomaly: result.isAnomaly,
      isSuspicious: result.isSuspicious,
      riskLevel: result.riskLevel,
      rawAnomalyScore: result.rawAnomalyScore,
      evidence: result.evidence,
      reasons: result.reasons,
      explanation: result.explanation,
      recommendation: result.recommendation,
      detectionMethods: result.detectionMethods,
      analysisStatus: result.analysisStatus,
      groqStatus: result.groqStatus,
      modelName: result.model,
      modelVersion: result.modelVersion,
      mode: result.mode,
      status: nextStatus,
    });
  }

  const otherOpenAlert = await BehaviorAnalysis.exists({
    userId,
    _id: { $ne: analysis._id },
    status: { $in: OPEN_ALERT_STATUSES },
  });
  if (nextStatus === 'NEEDS_REVIEW' && !otherOpenAlert && !wasAlreadyReviewAlert) {
    await notifyAdmins({
      type: 'admin_review_needed',
      title: 'Unusual account activity needs review',
      message: `A ${userRole} account was flagged for unusual activity. This is a review signal, not a finding of wrongdoing.`,
      link: '/admin/moderation',
      data: {
        kind: 'behavior',
        summary: `Review unusual activity for ${userRole} account ${userId}.`,
        analysisId: String(analysis._id),
      },
    });
  }

  if (
    result.groqStatus === 'unavailable'
    && retryAttempt < MAX_GROQ_RETRIES
    && analysis.analysisStatus === 'partial'
  ) {
    scheduleGroqRetry(userId, analysis._id, retryAttempt + 1);
  }
  return analysis;
}

function scheduleGroqRetry(userId, analysisId, retryAttempt) {
  const key = String(analysisId);
  const previous = pendingRetries.get(key);
  if (previous) clearTimeout(previous);
  const delay = retryAttempt * 15000;
  const timer = setTimeout(async () => {
    pendingRetries.delete(key);
    try {
      await assessUserBehavior(userId, analysisId, retryAttempt);
    } catch (error) {
      console.error('[Behavior analysis retry]', error.message);
    }
  }, delay);
  timer.unref?.();
  pendingRetries.set(key, timer);
}

function scheduleBehaviorAssessment(userId) {
  if (!process.env.BEHAVIOR_AI_URL || !process.env.BEHAVIOR_API_KEY) {
    if (!warnedMissingConfiguration) {
      console.error('[Behavior analysis] Set BEHAVIOR_AI_URL and BEHAVIOR_API_KEY to enable assessments.');
      warnedMissingConfiguration = true;
    }
    return;
  }
  warnedMissingConfiguration = false;

  const key = String(userId);
  const currentTimer = pendingAssessments.get(key);
  if (currentTimer) clearTimeout(currentTimer);

  const timer = setTimeout(async () => {
    pendingAssessments.delete(key);
    if (assessmentsInFlight.has(key)) {
      assessmentQueued.add(key);
      return;
    }
    assessmentsInFlight.add(key);
    try {
      await assessUserBehavior(key);
    } catch (error) {
      console.error('[Behavior analysis]', error.message);
    } finally {
      assessmentsInFlight.delete(key);
      if (assessmentQueued.delete(key)) scheduleBehaviorAssessment(key);
    }
  }, 1500);
  timer.unref?.();
  pendingAssessments.set(key, timer);
}

module.exports = {
  assessUserBehavior,
  scheduleBehaviorAssessment,
  scheduleGroqRetry,
};
