const mongoose = require('mongoose');

const behaviorActivitySchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  userRole: { type: String, enum: ['client', 'freelancer'], required: true },
  eventType: {
    type: String,
    enum: [
      'JOB_CREATED',
      'JOB_DELETED',
      'JOB_CLOSED',
      'PROPOSAL_SUBMITTED',
      'MESSAGE_SENT',
      'REPORT_RECEIVED',
    ],
    required: true,
  },
  targetId: { type: mongoose.Schema.Types.ObjectId, default: null },
  recipientId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  externalLinkDetected: { type: Boolean, default: false },
  contentFingerprint: { type: String, default: null },
  occurredAt: { type: Date, default: Date.now },
}, { versionKey: false });

behaviorActivitySchema.index({ userId: 1, occurredAt: -1 });
behaviorActivitySchema.index({ userId: 1, eventType: 1, occurredAt: -1 });

module.exports = mongoose.model('BehaviorActivity', behaviorActivitySchema);
