// src/models/Job.js  (REPLACE)
// A job a client posts. Freelancers apply; hiring one creates a Project (Module 3 starts from there).
// Module 4 (FE-1): every published job is scanned for scams. The result is stored in `scamScan`.
const mongoose = require('mongoose');

// Result of the AI scam scan. Kept out of normal queries (select: false) so freelancers never receive it;
// admin code asks for it with .select('+scamScan').
const scamScanSchema = new mongoose.Schema({
  status:            { type: String, enum: ['scanned', 'failed'] },
  probability:       { type: Number, min: 0, max: 1 },              // RoBERTa model score
  ruleScore:         { type: Number, min: 0, max: 1 },
  riskScore:         { type: Number, min: 0, max: 1 },              // combined score shown with the final risk level
  riskLevel:         { type: String, enum: ['low', 'medium', 'high'] },   // final level (model + rules)
  riskReason:        { type: String },                               // model | rules | model+rules | none
  recommendedAction: { type: String },                               // publish | admin_review | hold_and_flag
  suspiciousPhrases: [{ _id: false, phrase: String, category: String }],
  signalCounts:      { type: mongoose.Schema.Types.Mixed },
  error:             { type: String },                               // only when status = failed
  scannedAt:         { type: Date },
  // filled in when an admin acts on the post (M28)
  review: {
    decision: { type: String, enum: ['safe', 'flagged', 'confirmed_scam'] },
    by:       { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    at:       { type: Date },
    note:     { type: String, maxlength: 1000 },
  },
}, { _id: false });

const jobSchema = new mongoose.Schema({
  client:      { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  title:       { type: String, required: true, trim: true, maxlength: 120 },
  description: { type: String, trim: true, maxlength: 5000, default: '' },
  skills:      [{ type: String, trim: true }],
  category:    { type: String, trim: true },
  budgetMin:   { type: Number, min: 0 },
  budgetMax:   { type: Number, min: 0 },
  currency:    { type: String, default: 'USD' },
  deadline:    { type: Date },
  startDate:   { type: Date },
  engagementType:  { type: String, enum: ['fixed', 'hourly'], default: 'fixed' },
  experienceLevel: { type: String, enum: ['junior', 'mid', 'senior'] },
  additionalRequirements: { type: String, trim: true, maxlength: 2000 },
  screeningQuestions: [{ _id: false, question: { type: String, trim: true, maxlength: 300 } }],

  // draft (saved, not public)
  //   -> open          (published; passed the scam check or an admin marked it safe)
  //   -> under_review  (held by the scam check, waiting for an admin)
  //   -> removed       (an admin confirmed it as a scam)
  //   -> in_progress   (a freelancer was hired)  |  closed (closed without hiring)
  status:      { type: String, enum: ['draft', 'open', 'under_review', 'removed', 'in_progress', 'closed'], default: 'open' },
  hiredFreelancer: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  project:     { type: mongoose.Schema.Types.ObjectId, ref: 'Project' },

  scamScan:    { type: scamScanSchema, select: false },
  moderationStatus: { type: String, enum: ['visible', 'hidden'], default: 'visible' },
  moderationReason: { type: String, trim: true, maxlength: 1000, default: '' },
  moderatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  moderatedAt: { type: Date, default: null },
}, { timestamps: true });

jobSchema.index({ client: 1, createdAt: -1 });
jobSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model('Job', jobSchema);