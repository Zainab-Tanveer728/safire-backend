// src/models/ProfileRiskScore.js
// Module 4 (FE-3): the latest fake-profile result for each user (ONE document per user, updated on every analysis).
const mongoose = require('mongoose');
const { Schema } = mongoose;

const schema = new Schema({
  user:              { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
  fakeProbability:   { type: Number, min: 0, max: 1, required: true },
  riskLevel:         { type: String, enum: ['low', 'medium', 'high'], required: true },
  isFlagged:         { type: Boolean, default: false },
  recommendedAction: { type: String },
  redFlags:          [{ _id: false, signal: String, detail: String }],
  features:          { type: Schema.Types.Mixed },          // the numbers sent to the AI (useful for the report)
  review: {                                                 // the admin's decision (M29 "View Report")
    decision: { type: String, enum: ['cleared', 'confirmed_fake'] },
    by:       { type: Schema.Types.ObjectId, ref: 'User' },
    at:       { type: Date },
    note:     { type: String },
  },
  analyzedAt: { type: Date },
}, { timestamps: true });

schema.index({ riskLevel: 1, fakeProbability: -1 });

// High-risk profiles need review; medium risk is monitored separately from clear profiles.
schema.statics.statusOf = function (doc) {
  if (doc.review?.decision === 'confirmed_fake') return 'confirmed';
  if (doc.review?.decision === 'cleared') return 'cleared';
  if (doc.riskLevel === 'high') return 'flagged';
  if (doc.riskLevel === 'medium') return 'medium';
  return 'clear';
};

module.exports = mongoose.model('ProfileRiskScore', schema);