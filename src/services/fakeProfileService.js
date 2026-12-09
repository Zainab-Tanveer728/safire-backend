// src/services/fakeProfileService.js
// Module 4 (FE-3): fake profile scoring.
const User = require('../models/User');
const ProfileRiskScore = require('../models/ProfileRiskScore');
const ai = require('./aiProfileTrustService');
const sig = require('./moduleFourSignals');
const { createRunner } = require('./backgroundRun');
const { notifyAdmins } = require('./notificationService');

const USER_FILTER = { role: { $in: ['freelancer', 'client'] }, status: { $ne: 'removed' } };
const analysisRun = createRunner();

// Scores ONE user and saves the result (one document per user).
async function analyzeUser(user) {
  const features = sig.buildProfileFeatures(user, await sig.getActivity(user));
  const r = await ai.analyzeProfile(user._id, features);
  const previous = await ProfileRiskScore.findOne({ user: user._id }).select('riskLevel review.decision').lean();
  const score = await ProfileRiskScore.findOneAndUpdate(
    { user: user._id },
    { $set: { fakeProbability: r.fakeProbability, riskLevel: r.riskLevel, isFlagged: r.isFlagged,
      recommendedAction: r.recommendedAction, redFlags: r.redFlags, features, analyzedAt: new Date() } },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true });

  if (r.riskLevel === 'high' && previous?.riskLevel !== 'high' && !previous?.review?.decision) {
    await notifyAdmins({
      type: 'admin_review_needed',
      data: { kind: 'profile', userId: user._id, summary: `${user.name || 'A profile'} has a high fake-profile risk score and needs review.` },
    });
  }
  return score;
}

// "Run Analysis" (M29): scores every user, in the background.
const startAnalysisRun = () => analysisRun.start(USER_FILTER, analyzeUser);

function scheduleProfileAnalysis(user) {
  setImmediate(() => {
    analyzeUser(user).catch((err) => {
      console.error(`[FakeProfile] Automatic analysis failed for ${user._id}: ${err.message}`);
    });
  });
}

module.exports = {
  analyzeUser, startAnalysisRun, scheduleProfileAnalysis, analysisState: analysisRun.state,
};