const BehaviorActivity = require('../models/BehaviorActivity');
const User = require('../models/User');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const FEATURE_COLUMNS = [
  'jobsCreated1h',
  'jobsCreated24h',
  'jobsDeleted24h',
  'jobsClosed24h',
  'proposalsSubmitted1h',
  'proposalsSubmitted24h',
  'messagesSent1h',
  'messagesSent24h',
  'uniqueRecipients24h',
  'externalLinksSent24h',
  'duplicateContentRatio24h',
  'reportsReceived30d',
  'accountAgeDays',
];

const countMap = (rows = []) => Object.fromEntries(rows.map(({ _id, count }) => [_id, count]));
const firstCount = (rows = []) => rows[0]?.count || 0;

async function buildBehaviorFeatures(userId) {
  const user = await User.findById(userId).select('role createdAt').lean();
  if (!user || !['client', 'freelancer'].includes(user.role)) {
    throw new Error('Behavior features require an existing client or freelancer.');
  }

  const now = new Date();
  const oneHourAgo = new Date(now.getTime() - HOUR);
  const oneDayAgo = new Date(now.getTime() - DAY);
  const thirtyDaysAgo = new Date(now.getTime() - 30 * DAY);

  const [facets = {}] = await BehaviorActivity.aggregate([
    { $match: { userId: user._id, occurredAt: { $gte: thirtyDaysAgo } } },
    {
      $facet: {
        hourCounts: [
          { $match: { occurredAt: { $gte: oneHourAgo } } },
          { $group: { _id: '$eventType', count: { $sum: 1 } } },
        ],
        dayCounts: [
          { $match: { occurredAt: { $gte: oneDayAgo } } },
          { $group: { _id: '$eventType', count: { $sum: 1 } } },
        ],
        reportCount: [
          { $match: { eventType: 'REPORT_RECEIVED' } },
          { $count: 'count' },
        ],
        recipientCount: [
          {
            $match: {
              occurredAt: { $gte: oneDayAgo },
              recipientId: { $ne: null },
              eventType: { $in: ['PROPOSAL_SUBMITTED', 'MESSAGE_SENT'] },
            },
          },
          { $group: { _id: '$recipientId' } },
          { $count: 'count' },
        ],
        externalLinkCount: [
          {
            $match: {
              occurredAt: { $gte: oneDayAgo },
              eventType: { $in: ['PROPOSAL_SUBMITTED', 'MESSAGE_SENT'] },
              externalLinkDetected: true,
            },
          },
          { $count: 'count' },
        ],
        duplicateStats: [
          {
            $match: {
              occurredAt: { $gte: oneDayAgo },
              eventType: { $in: ['PROPOSAL_SUBMITTED', 'MESSAGE_SENT'] },
              contentFingerprint: { $ne: null },
            },
          },
          { $group: { _id: '$contentFingerprint', count: { $sum: 1 } } },
          {
            $group: {
              _id: null,
              total: { $sum: '$count' },
              repeated: {
                $sum: {
                  $cond: [{ $gt: ['$count', 1] }, { $subtract: ['$count', 1] }, 0],
                },
              },
            },
          },
        ],
      },
    },
  ]);

  const hourCounts = countMap(facets.hourCounts);
  const dayCounts = countMap(facets.dayCounts);
  const duplicateStats = facets.duplicateStats?.[0];
  const accountAgeDays = Math.max(0, (now.getTime() - new Date(user.createdAt).getTime()) / DAY);

  return {
    userRole: user.role,
    features: {
      jobsCreated1h: hourCounts.JOB_CREATED || 0,
      jobsCreated24h: dayCounts.JOB_CREATED || 0,
      jobsDeleted24h: dayCounts.JOB_DELETED || 0,
      jobsClosed24h: dayCounts.JOB_CLOSED || 0,
      proposalsSubmitted1h: hourCounts.PROPOSAL_SUBMITTED || 0,
      proposalsSubmitted24h: dayCounts.PROPOSAL_SUBMITTED || 0,
      messagesSent1h: hourCounts.MESSAGE_SENT || 0,
      messagesSent24h: dayCounts.MESSAGE_SENT || 0,
      uniqueRecipients24h: firstCount(facets.recipientCount),
      externalLinksSent24h: firstCount(facets.externalLinkCount),
      duplicateContentRatio24h: duplicateStats?.total
        ? duplicateStats.repeated / duplicateStats.total
        : 0,
      reportsReceived30d: firstCount(facets.reportCount),
      accountAgeDays,
    },
  };
}

module.exports = { buildBehaviorFeatures, FEATURE_COLUMNS };
