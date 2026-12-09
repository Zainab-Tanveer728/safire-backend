const mongoose = require('mongoose');

const moderationRecordSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  sourceType: {
    type: String,
    enum: [
      'chat_message',
      'application_cover_letter',
      'proposal_cover_letter',
      'job_post',
      'review',
      'review_reply',
      'profile_bio',
      'profile_headline',
      'dispute_reason',
      'change_request_comment',
      'change_request_proposed_text',
      'change_request_reason',
    ],
    required: true,
  },
  sourceId: { type: mongoose.Schema.Types.ObjectId },
  excerpt: { type: String, required: true, maxlength: 240 },
  aiReason: { type: String, maxlength: 200 },
  category: { type: String, enum: ['profanity', 'harassment', 'hate', 'sexual', 'threat'], required: true },
  severity: { type: String, enum: ['mild', 'severe'], required: true },
  detectedBy: { type: String, enum: ['local', 'gemini', 'both', 'local_fallback'], required: true },
  status: { type: String, enum: ['blocked', 'pending_review', 'warned', 'actioned', 'dismissed'], default: 'blocked' },
  strikeNumber: { type: Number, min: 0, required: true },
  appealRequestedAt: { type: Date },
  appealReason: { type: String, maxlength: 1000 },
  appealDecision: { type: String, enum: ['pending', 'upheld', 'overturned'] },
  reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  reviewedAt: { type: Date },
  reviewAction: { type: String, enum: ['dismiss', 'warn', 'suspend', 'reactivate', 'remove', 'uphold_appeal', 'overturn_appeal'] },
}, { timestamps: true });

moderationRecordSchema.index({ status: 1, severity: 1, createdAt: -1 });
moderationRecordSchema.index({ status: 1, createdAt: -1 });
moderationRecordSchema.index({ category: 1, createdAt: -1 });
moderationRecordSchema.index({ sourceType: 1, createdAt: -1 });
moderationRecordSchema.index({ appealDecision: 1, createdAt: -1 });
moderationRecordSchema.index({ user: 1, createdAt: -1 });
moderationRecordSchema.index({ sourceType: 1, sourceId: 1 });

module.exports = mongoose.model('ContentModerationRecord', moderationRecordSchema);
