const mongoose = require('mongoose');

const freelancerSafetyReportSchema = new mongoose.Schema({
  freelancer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  reporter: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  category: {
    type: String,
    enum: ['identity', 'payment', 'communication', 'work_samples', 'other'],
    required: true,
  },
  details: { type: String, trim: true, required: true, maxlength: 2000 },
  status: {
    type: String,
    enum: ['PENDING', 'UNDER_REVIEW', 'RESOLVED', 'DISMISSED'],
    default: 'PENDING',
  },
  reviewNotes: { type: String, trim: true, maxlength: 2000, default: '' },
  reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  reviewedAt: { type: Date, default: null },
}, { timestamps: true });

freelancerSafetyReportSchema.index({ status: 1, createdAt: -1 });
freelancerSafetyReportSchema.index({ freelancer: 1, reporter: 1, status: 1 });

module.exports = mongoose.model('FreelancerSafetyReport', freelancerSafetyReportSchema);
