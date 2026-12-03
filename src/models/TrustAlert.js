// src/models/TrustAlert.js
// Module 4 (FE-4): one warning about one user (M30 "Active System Warnings").
const mongoose = require('mongoose');
const { Schema } = mongoose;

const schema = new Schema({
  user:         { type: Schema.Types.ObjectId, ref: 'User', required: true },
  type:         { type: String, required: true },      // e.g. low_trust_score, fake_profile, sudden_drop
  severity:     { type: String, enum: ['info', 'warning', 'critical'], default: 'warning' },
  message:      { type: String, required: true },
  status:       { type: String, enum: ['open', 'resolved'], default: 'open' },
  autoResolved: { type: Boolean, default: false },     // true when a later recalculation no longer found the problem
  resolvedBy:   { type: Schema.Types.ObjectId, ref: 'User' },
  resolvedAt:   { type: Date },
}, { timestamps: true });

schema.index({ user: 1, status: 1 });
schema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model('TrustAlert', schema);