const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const JobApplication = require('../src/models/JobApplication');
const { getActivity } = require('../src/services/moduleFourSignals');

test('fake-profile activity signals use recent job applications and user messages', async (t) => {
  const originalCountDocuments = JobApplication.countDocuments;
  const originalAggregate = JobApplication.aggregate;
  const userId = new mongoose.Types.ObjectId();
  const repeatedMessage = 'Please review the latest project document before our weekly meeting';

  JobApplication.countDocuments = async (filter) => {
    assert.equal(String(filter.freelancer), String(userId));
    assert.equal(filter.status.$ne, 'invited');
    return 6;
  };
  JobApplication.aggregate = async (pipeline) => {
    assert.deepEqual(pipeline[0], { $match: { freelancer: userId } });
    return [{
      summary: [{ count: 4, withLinks: 2 }],
      samples: [{ text: repeatedMessage }, { text: repeatedMessage }],
    }];
  };
  t.after(() => {
    JobApplication.countDocuments = originalCountDocuments;
    JobApplication.aggregate = originalAggregate;
  });

  const activity = await getActivity({
    _id: userId,
    role: 'freelancer',
    createdAt: new Date(Date.now() - 60 * 86400000),
  });

  assert.deepEqual(activity, {
    posting_frequency: 0.2,
    messages_per_day: 0.13,
    external_link_ratio: 0.5,
    msg_similarity: 1,
  });
});
