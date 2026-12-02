const mongoose = require('mongoose');

const behaviorAnalysisSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  userRole: { type: String, enum: ['client', 'freelancer'], required: true },
  features: { type: mongoose.Schema.Types.Mixed, required: true },
  isAnomaly: { type: Boolean, required: true },
  isSuspicious: { type: Boolean, required: true },
  riskLevel: { type: String, enum: ['LOW', 'MEDIUM', 'HIGH'], required: true },
  rawAnomalyScore: { type: Number, default: null },
  evidence: [{ type: String }],
  reasons: [{ type: String }],
  explanation: { type: String, maxlength: 1000, default: '' },
  recommendation: { type: String, enum: ['NO_ACTION', 'ADMIN_REVIEW'], required: true },
  detectionMethods: { type: mongoose.Schema.Types.Mixed, required: true },
  analysisStatus: { type: String, enum: ['completed', 'partial'], required: true },
  groqStatus: {
    type: String,
    enum: ['completed', 'unavailable', 'not_configured', 'skipped_insufficient_data'],
    required: true,
  },
  modelName: { type: String, required: true },
  modelVersion: { type: String, required: true },
  mode: {
    type: String,
    enum: ['hybrid'],
    required: true,
  },
  status: {
    type: String,
    enum: [
      'NORMAL',
      'PENDING_AI',
      'NEEDS_REVIEW',
      'UNDER_REVIEW',
      'DISMISSED',
      'CONFIRMED',
      'VERIFIED_NORMAL',
    ],
    default: 'NORMAL',
  },
  reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  reviewedAt: { type: Date, default: null },
  reviewNotes: { type: String, maxlength: 2000, default: '' },
}, { timestamps: true });

behaviorAnalysisSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model('BehaviorAnalysis', behaviorAnalysisSchema);
