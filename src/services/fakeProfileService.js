// src/services/fakeProfileService.js
// Module 4 (FE-3): fake profile scoring.
const User = require('../models/User');
const ProfileRiskScore = require('../models/ProfileRiskScore');
const ai = require('./aiProfileTrustService');
const sig = require('./moduleFourSignals');
const { createRunner } = require('./backgroundRun');

const USER_FILTER = { role: { $in: ['freelancer', 'client'] }, status: { $ne: 'removed' } };
const analysisRun = createRunner();

// Scores ONE user and saves the result (one document per user).
async function analyzeUser(user) {
  const features = sig.buildProfileFeatures(user, await sig.getActivity(user));
  const r = await ai.analyzeProfile(user._id, features);
  return ProfileRiskScore.findOneAndUpdate(
    { user: user._id },
    { $set: { fakeProbability: r.fakeProbability, riskLevel: r.riskLevel, isFlagged: r.isFlagged,
      recommendedAction: r.recommendedAction, redFlags: r.redFlags, features, analyzedAt: new Date() } },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true });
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