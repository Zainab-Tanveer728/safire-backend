const test = require('node:test');
const assert = require('node:assert/strict');

const BehaviorActivity = require('../src/models/BehaviorActivity');
const detectionService = require('../src/services/behaviorDetectionService');
const User = require('../src/models/User');

const originalCreate = BehaviorActivity.create;
const originalSchedule = detectionService.scheduleBehaviorAssessment;
const originalFindById = User.findById;
const originalAggregate = BehaviorActivity.aggregate;
const originalFingerprintSecret = process.env.BEHAVIOR_API_KEY;

let storedActivity;
let scheduledUserId;

BehaviorActivity.create = async (document) => {
  storedActivity = document;
  return document;
};
detectionService.scheduleBehaviorAssessment = (userId) => {
  scheduledUserId = String(userId);
};
process.env.BEHAVIOR_API_KEY = 'test-behavior-fingerprint-secret';

const { recordBehaviorActivity } = require('../src/services/behaviorActivityService');
const { buildBehaviorFeatures, FEATURE_COLUMNS } = require('../src/services/behaviorFeatureService');

test.after(() => {
  BehaviorActivity.create = originalCreate;
  detectionService.scheduleBehaviorAssessment = originalSchedule;
  User.findById = originalFindById;
  BehaviorActivity.aggregate = originalAggregate;
  if (originalFingerprintSecret === undefined) {
    delete process.env.BEHAVIOR_API_KEY;
  } else {
    process.env.BEHAVIOR_API_KEY = originalFingerprintSecret;
  }
});

test('activity logger stores only privacy-safe content metadata', async () => {
  const eventTypes = BehaviorActivity.schema.path('eventType').enumValues;
  assert.ok(eventTypes.includes('JOB_CLOSED'));
  assert.ok(eventTypes.includes('REPORT_RECEIVED'));

  const userId = '507f1f77bcf86cd799439011';
  await recordBehaviorActivity({
    userId,
    userRole: 'freelancer',
    eventType: 'MESSAGE_SENT',
    recipientId: '507f1f77bcf86cd799439012',
    content: 'Hello   there https://example.com/private',
  });

  assert.equal(storedActivity.userId, userId);
  assert.equal(storedActivity.externalLinkDetected, true);
  assert.match(storedActivity.contentFingerprint, /^[a-f0-9]{64}$/);
  assert.equal(Object.hasOwn(storedActivity, 'content'), false);
  assert.equal(scheduledUserId, userId);
});

test('feature builder maps Mongo aggregation counts to the fixed feature contract', async () => {
  const user = {
    _id: '507f1f77bcf86cd799439011',
    role: 'freelancer',
    createdAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
  };
  User.findById = () => ({
    select: () => ({ lean: async () => user }),
  });
  BehaviorActivity.aggregate = async (pipeline) => {
    assert.deepEqual(pipeline[1].$facet.hourCounts[1].$group._id, '$eventType');
    assert.equal(pipeline[1].$facet.reportCount[0].$match.eventType, 'REPORT_RECEIVED');
    return [{
      hourCounts: [
        { _id: 'PROPOSAL_SUBMITTED', count: 3 },
        { _id: 'MESSAGE_SENT', count: 5 },
      ],
      dayCounts: [
        { _id: 'PROPOSAL_SUBMITTED', count: 7 },
        { _id: 'MESSAGE_SENT', count: 12 },
        { _id: 'JOB_CLOSED', count: 2 },
      ],
      reportCount: [{ count: 2 }],
      recipientCount: [{ count: 4 }],
      externalLinkCount: [{ count: 1 }],
      duplicateStats: [{ total: 10, repeated: 6 }],
    }];
  };

  const result = await buildBehaviorFeatures(user._id);
  assert.deepEqual(Object.keys(result.features), FEATURE_COLUMNS);
  assert.equal(result.features.proposalsSubmitted1h, 3);
  assert.equal(result.features.messagesSent24h, 12);
  assert.equal(result.features.jobsClosed24h, 2);
  assert.equal(result.userRole, 'freelancer');
  assert.equal(result.features.uniqueRecipients24h, 4);
  assert.equal(result.features.duplicateContentRatio24h, 0.6);
  assert.equal(result.features.reportsReceived30d, 2);
  assert.ok(result.features.accountAgeDays >= 10);
});
