const test = require('node:test');
const assert = require('node:assert/strict');
const ProfileRiskScore = require('../src/models/ProfileRiskScore');

test('medium model scores are shown as medium risk, not clear', () => {
  assert.equal(ProfileRiskScore.statusOf({ riskLevel: 'medium' }), 'medium');
  assert.equal(ProfileRiskScore.statusOf({ riskLevel: 'low' }), 'clear');
  assert.equal(ProfileRiskScore.statusOf({ riskLevel: 'high' }), 'flagged');
});

test('admin decisions take precedence over the current model risk band', () => {
  assert.equal(ProfileRiskScore.statusOf({ riskLevel: 'medium', review: { decision: 'cleared' } }), 'cleared');
  assert.equal(ProfileRiskScore.statusOf({ riskLevel: 'low', review: { decision: 'confirmed_fake' } }), 'confirmed');
});
