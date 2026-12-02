const mongoose = require('mongoose');

const platformAnnouncementSchema = new mongoose.Schema({
  title: { type: String, required: true, trim: true, maxlength: 120 },
  body: { type: String, required: true, trim: true, maxlength: 4000 },
  audience: { type: String, enum: ['all', 'client', 'freelancer'], required: true },
  link: { type: String, trim: true, maxlength: 300, default: '' },
  highPriority: { type: Boolean, default: false },
  recipientCount: { type: Number, min: 0, default: 0 },
  deliveredCount: { type: Number, min: 0, default: 0 },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
}, { timestamps: true });

platformAnnouncementSchema.index({ createdAt: -1 });

module.exports = mongoose.model('PlatformAnnouncement', platformAnnouncementSchema);
