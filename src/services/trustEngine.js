// src/services/trustEngine.js
// Module 4 (FE-4): collects everything about a user, asks the AI service for the trust score,
// saves it on the user, keeps the warnings (TrustAlert) up to date and, if the admin allowed it, suspends.
const User = require('../models/User');
const ProfileRiskScore = require('../models/ProfileRiskScore');
const TrustAlert = require('../models/TrustAlert');
const TrustSetting = require('../models/TrustSetting');
const ai = require('./aiProfileTrustService');
const sig = require('./moduleFourSignals');
const { analyzeUser } = require('./fakeProfileService');
const { createRunner } = require('./backgroundRun');

const USER_FILTER = { role: { $in: ['freelancer', 'client'] }, status: { $ne: 'removed' } };
const trustRun = createRunner();

// Keeps TrustAlert in step with the latest result: new problems -> new alert, solved problems -> resolved.
async function syncAlerts(userId, alerts) {
  const current = new Map(alerts.filter((a) => a.severity !== 'info').map((a) => [a.type, a]));
  const open = await TrustAlert.find({ user: userId, status: 'open' });
  for (const o of open) {
    const now = current.get(o.type);
    if (!now) { o.status = 'resolved'; o.autoResolved = true; o.resolvedAt = new Date(); await o.save(); continue; }
    o.message = now.message; o.severity = now.severity; await o.save();
    current.delete(o.type);
  }
  for (const a of current.values()) await TrustAlert.create({ user: userId, type: a.type, severity: a.severity, message: a.message });
}

async function recalculateUser(userOrId) {
  const user = userOrId?._id ? userOrId : await User.findById(userOrId);
  if (!user) throw new Error('User not found');
  const settings = await TrustSetting.getSettings();

  // Fresh fake-profile score first (if the AI fails, use the last saved one)
  let risk;
  try { risk = await analyzeUser(user); } catch { risk = await ProfileRiskScore.findOne({ user: user._id }); }

  const f = sig.buildProfileFeatures(user, {});
  const [scamRisk, anomaly, pay, fb] = await Promise.all([
    sig.getScamRisk(user._id), sig.getAnomalyScore(user._id), sig.getPaymentStats(user._id), sig.getFeedbackStats(user._id),
  ]);

  const r = await ai.computeTrustScore({
    user_id: String(user._id),
    scam_risk: scamRisk, anomaly_score: anomaly, fake_probability: risk ? risk.fakeProbability : null,
    email_verified: f.email_verified, github_linked: f.github_linked, linkedin_linked: f.linkedin_linked,
    profile_completeness: f.profile_completeness,
    payment_verified: f.payment_verified, ...pay, ...fb,
    // only trust an earlier score that Module 4 itself saved (the old onboarding formula has a different meaning)
    previous_score: user.trustScore?.level ? user.trustScore.overall : null,
    warning_threshold: settings.warningThreshold, suspend_threshold: settings.suspendThreshold,
  });

  const part = Object.fromEntries(r.components.map((c) => [c.name, c.score]));
  const set = {
    'trustScore.overall': r.trustScore,
    'trustScore.behaviorScore': part['Behavior Analysis'],
    'trustScore.verificationScore': part['Profile Verification'],
    'trustScore.paymentScore': part['Payment Info'],
    'trustScore.feedbackScore': part['Feedback Rating'],
    'trustScore.level': r.level,
    'trustScore.lastUpdated': new Date(),
  };

  let autoSuspended = false;
  if (settings.autoSuspend && r.recommendedAction === 'auto_suspend' && user.role !== 'admin' && user.status === 'active') {
    Object.assign(set, {
      status: 'suspended',
      isSuspended: true,
      suspendReason: 'Trust score fell below the auto-suspend threshold.',
      suspensionSource: 'system',
      suspendedUntil: null,
    });
    autoSuspended = true;
  }
  await User.updateOne({ _id: user._id }, { $set: set });
  await syncAlerts(user._id, r.alerts);

  return { userId: user._id, trustScore: r.trustScore, level: r.level, recommendedAction: r.recommendedAction,
    components: r.components, alerts: r.alerts, autoSuspended };
}

// "Recalculate All" (M30): every user, in the background.
const startTrustRun = () => trustRun.start(USER_FILTER, recalculateUser);

module.exports = { recalculateUser, startTrustRun, trustState: trustRun.state };