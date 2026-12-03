// src/controllers/scamController.js
// Module 4 (FE-1) admin side (M27 dashboard cards, M28 job post analysis and the review queue).
// All routes are admin only (see routes/scamRoutes.js).
const mongoose = require('mongoose');
const Job            = require('../models/Job');
const JobApplication = require('../models/JobApplication');
const { notify, notifyAdmins } = require('../services/notificationService');
const { scanJobPost } = require('../services/aiScamService');

const isId = (v) => mongoose.Types.ObjectId.isValid(v);
const wrap = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (err) { console.error('[Scam]', err.message); res.status(500).json({ message: 'Server error.' }); }
};
const note = (req) => String(req.body?.note || req.body?.reason || '').trim().slice(0, 1000);
const badId = (req, res) => { if (!isId(req.params.id)) { res.status(400).json({ message: 'Invalid job id.' }); return true; } return false; };

// GET /api/admin/scam/stats   -> numbers for the M27 cards
exports.stats = wrap(async (req, res) => {
  const [byRisk, underReview, removed, failedScans] = await Promise.all([
    Job.aggregate([{ $match: { 'scamScan.status': 'scanned' } }, { $group: { _id: '$scamScan.riskLevel', n: { $sum: 1 } } }]),
    Job.countDocuments({ status: 'under_review' }),
    Job.countDocuments({ status: 'removed' }),
    Job.countDocuments({ 'scamScan.status': 'failed', status: 'under_review' }),
  ]);
  const risk = { low: 0, medium: 0, high: 0 };
  byRisk.forEach((r) => { if (r._id in risk) risk[r._id] = r.n; });
  res.json({ scanned: risk.low + risk.medium + risk.high, risk, underReview, removed, failedScans });
});

// GET /api/admin/scam/queue?status=under_review|removed|open   (default under_review), highest risk first
exports.queue = wrap(async (req, res) => {
  const status = ['under_review', 'removed', 'open'].includes(req.query.status) ? req.query.status : 'under_review';
  const jobs = await Job.find({ status }).select('+scamScan').sort({ createdAt: -1 }).limit(100)
    .populate('client', 'name email avatarUrl isVerified').lean();
  const items = jobs.map((j) => ({
    _id: j._id, title: j.title, status: j.status, createdAt: j.createdAt, client: j.client,
    scan: j.scamScan ? {
      status: j.scamScan.status, probability: j.scamScan.probability, ruleScore: j.scamScan.ruleScore,
      riskScore: j.scamScan.riskScore ?? Math.max(j.scamScan.probability || 0, j.scamScan.ruleScore || 0),
      riskLevel: j.scamScan.riskLevel,
      riskReason: j.scamScan.riskReason, signals: Object.keys(j.scamScan.signalCounts || {}).length,
      review: j.scamScan.review,
    } : null,
  })).sort((a, b) => (b.scan?.riskScore ?? -1) - (a.scan?.riskScore ?? -1));
  res.json({ jobs: items });
});

// GET /api/admin/scam/jobs/:id   -> the full analysis (M28)
exports.getOne = wrap(async (req, res) => {
  if (badId(req, res)) return;
  const job = await Job.findById(req.params.id).select('+scamScan')
    .populate('client', 'name email avatarUrl isVerified company.companyName company.website createdAt').lean();
  if (!job) return res.status(404).json({ message: 'Job not found.' });
  const applicationCount = await JobApplication.countDocuments({ job: job._id });
  res.json({ job, applicationCount });
});

// POST /api/admin/scam/jobs/:id/approve   "Mark Safe": the held post goes live
exports.approve = wrap(async (req, res) => {
  if (badId(req, res)) return;
  const job = await Job.findOneAndUpdate({ _id: req.params.id, status: 'under_review' },
    { $set: { status: 'open', 'scamScan.review': { decision: 'safe', by: req.user._id, at: new Date(), note: note(req) } } },
    { returnDocument: 'after' });
  if (!job) return res.status(409).json({ message: 'Only a job that is waiting for review can be approved.' });
  await notify(job.client, { type: 'job_post_published', data: { jobTitle: job.title, jobId: job._id } });
  res.json({ job });
});

// POST /api/admin/scam/jobs/:id/flag   body: { reason }   warns the client; the post stays on hold
exports.flag = wrap(async (req, res) => {
  if (badId(req, res)) return;
  const reason = note(req);
  const job = await Job.findOneAndUpdate({ _id: req.params.id, status: 'under_review' },
    { $set: { 'scamScan.review': { decision: 'flagged', by: req.user._id, at: new Date(), note: reason } } },
    { returnDocument: 'after' });
  if (!job) return res.status(409).json({ message: 'Only a job that is waiting for review can be flagged.' });
  await notify(job.client, { type: 'job_post_flagged', data: { jobTitle: job.title, jobId: job._id, reason } });
  res.json({ job });
});

// POST /api/admin/scam/jobs/:id/confirm-scam   removes the post, rejects its applications, tells everyone
exports.confirmScam = wrap(async (req, res) => {
  if (badId(req, res)) return;
  const job = await Job.findOneAndUpdate({ _id: req.params.id, status: { $in: ['under_review', 'open'] } },
    { $set: { status: 'removed', 'scamScan.review': { decision: 'confirmed_scam', by: req.user._id, at: new Date(), note: note(req) } } },
    { returnDocument: 'after' });
  if (!job) return res.status(409).json({ message: 'Only an open or held job can be removed as a scam.' });

  const live = { $in: ['invited', 'pending', 'shortlisted', 'offered'] };
  const apps = await JobApplication.find({ job: job._id, status: live }).select('freelancer status');
  await JobApplication.updateMany({ job: job._id, status: live }, { $set: { status: 'rejected' }, $unset: { offerSlot: '' } });
  await Promise.all(apps.filter((a) => a.status !== 'invited')   // an invitation alone is not an application
    .map((a) => notify(a.freelancer, { type: 'applied_job_scam_confirmed', data: { jobTitle: job.title } })));
  await notify(job.client, { type: 'job_post_removed_scam', data: { jobTitle: job.title, jobId: job._id } });
  res.json({ job });
});

// POST /api/admin/scam/jobs/:id/rescan   rechecks the post and holds it if the new scan requires review.
exports.rescan = wrap(async (req, res) => {
  if (badId(req, res)) return;
  const job = await Job.findById(req.params.id).populate('client', 'company.description');
  if (!job) return res.status(404).json({ message: 'Job not found.' });
  if (!['under_review', 'open'].includes(job.status)) return res.status(409).json({ message: 'Only an open or held job can be scanned again.' });
  let scan;
  try {
    scan = await scanJobPost({ ...job.toObject(), companyProfile: job.client?.company?.description });
  } catch (err) {
    return res.status(502).json({ message: `The AI service could not scan this job: ${err.message}` });
  }
  const nextStatus = job.status === 'open' && scan.riskLevel !== 'low' ? 'under_review' : job.status;
  const update = { $set: { status: nextStatus, 'scamScan.status': 'scanned', 'scamScan.probability': scan.probability,
    'scamScan.ruleScore': scan.ruleScore, 'scamScan.riskScore': scan.riskScore,
    'scamScan.riskLevel': scan.riskLevel, 'scamScan.riskReason': scan.riskReason, 'scamScan.recommendedAction': scan.recommendedAction,
    'scamScan.suspiciousPhrases': scan.suspiciousPhrases, 'scamScan.signalCounts': scan.signalCounts, 'scamScan.scannedAt': new Date() },
    $unset: { 'scamScan.error': '' } };
  if (nextStatus === 'under_review' && job.status === 'open') update.$unset['scamScan.review'] = '';
  const updated = await Job.findOneAndUpdate({ _id: job._id, status: { $in: ['under_review', 'open'] } },
    update, { returnDocument: 'after' });
  if (!updated) return res.status(409).json({ message: 'This job changed while it was being scanned. Refresh and try again.' });
  if (nextStatus === 'under_review' && job.status === 'open') {
    await Promise.all([
      notify(job.client?._id, { type: 'job_post_held', data: { jobTitle: job.title, jobId: job._id } }),
      notifyAdmins({ type: 'admin_review_needed', data: { kind: 'job_post', summary: `"${job.title}" was held for review (${scan.riskLevel} risk).` } }),
    ]);
  }
  res.json({ scan, jobStatus: updated.status });
});