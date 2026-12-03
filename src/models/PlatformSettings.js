const mongoose = require('mongoose');

const platformSettingsSchema = new mongoose.Schema({
  key: { type: String, unique: true, default: 'global' },
  registrationEnabled: { type: Boolean, default: true },
  maintenanceMode: { type: Boolean, default: false },
  featureFlags: {
    aiProfileAnalysis: { type: Boolean, default: true },
    proposals: { type: Boolean, default: true },
    skillGap: { type: Boolean, default: true },
    resumeEnhancer: { type: Boolean, default: true },
    gigOptimizer: { type: Boolean, default: true },
    meetings: { type: Boolean, default: true },
    requirementExtraction: { type: Boolean, default: true },
    marketplace: { type: Boolean, default: true },
  },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
}, { timestamps: true });

module.exports = mongoose.model('PlatformSettings', platformSettingsSchema);
