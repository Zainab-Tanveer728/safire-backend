const test = require('node:test');
const assert = require('node:assert/strict');
const ProfileRiskScore = require('../src/models/ProfileRiskScore');
const ai = require('../src/services/aiProfileTrustService');
const signals = require('../src/services/moduleFourSignals');
const notifications = require('../src/services/notificationService');

const servicePath = require.resolve('../src/services/fakeProfileService');
const originals = {
  findOne: ProfileRiskScore.findOne,
  findOneAndUpdate: ProfileRiskScore.findOneAndUpdate,
  analyzeProfile: ai.analyzeProfile,
  buildProfileFeatures: signals.buildProfileFeatures,
  getActivity: signals.getActivity,
  notifyAdmins: notifications.notifyAdmins,
};
const sentNotifications = [];

notifications.notifyAdmins = async (notification) => sentNotifications.push(notification);
delete require.cache[servicePath];
const { analyzeUser } = require(servicePath);

test('notifies admins once when a profile first reaches high risk', async (t) => {
  let existing = null;
  let result = { riskLevel: 'high', fakeProbability: 0.81, isFlagged: true, redFlags: [] };
  ProfileRiskScore.findOne = () => ({ select: () => ({ lean: async () => existing }) });
  ProfileRiskScore.findOneAndUpdate = async () => ({ riskLevel: result.riskLevel });
  ai.analyzeProfile = async () => result;
  signals.buildProfileFeatures = () => ({});
  signals.getActivity = async () => ({});
  sentNotifications.length = 0;
  t.after(() => {
    ProfileRiskScore.findOne = originals.findOne;
    ProfileRiskScore.findOneAndUpdate = originals.findOneAndUpdate;
    ai.analyzeProfile = originals.analyzeProfile;
    signals.buildProfileFeatures = originals.buildProfileFeatures;
    signals.getActivity = originals.getActivity;
    notifications.notifyAdmins = originals.notifyAdmins;
    delete require.cache[servicePath];
  });

  const user = { _id: 'profile-1', name: 'Example Client' };
  await analyzeUser(user);
  assert.equal(sentNotifications.length, 1);
  assert.equal(sentNotifications[0].data.kind, 'profile');
  assert.equal(sentNotifications[0].data.userId, user._id);
  assert.match(sentNotifications[0].data.summary, /Example Client/);

  existing = { riskLevel: 'high' };
  await analyzeUser(user);
  assert.equal(sentNotifications.length, 1);

  existing = null;
  result = { ...result, riskLevel: 'medium' };
  await analyzeUser(user);
  assert.equal(sentNotifications.length, 1);
});
