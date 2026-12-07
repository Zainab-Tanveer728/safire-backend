// src/controllers/fakeProfileController.js
// Module 4 (FE-3) admin side: M29 "Fake Profile Detection Report".
// All routes are admin only (see routes/fakeProfileRoutes.js).
const mongoose = require('mongoose');
const User = require('../models/User');
const ProfileRiskScore = require('../models/ProfileRiskScore');
const fp = require('../services/fakeProfileService');

const isId = (v) => mongoose.Types.ObjectId.isValid(v);
const wrap = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (err) { console.error('[FakeProfile]', err.message); res.status(500).json({ message: 'Server error.' }); }
};
const note = (req) => String(req.body?.note || '').trim().slice(0, 1000);
const badId = (req, res) => { if (!isId(req.params.id)) { res.status(400).json({ message: 'Invalid id.' }); return true; } return false; };
const pct = (p) => Math.round(p * 1000) / 10;                       // 0.984 -> 98.4 (the M29 "classification score")
const aiDown = (res, err) => res.status(502).json({ message: `The AI service could not do this: ${err.message}` });

// High-risk profiles need review; unresolved medium-risk profiles stay visible separately.
const FILTERS = {
  open:      { riskLevel: 'high', 'review.decision': { $exists: false } },
  flagged:   { riskLevel: 'high', 'review.decision': { $exists: false } },
  medium:    { riskLevel: 'medium', 'review.decision': { $exists: false } },
  confirmed: { 'review.decision': 'confirmed_fake' },
  cleared:   { $or: [
    { 'review.decision': 'cleared' },
    { riskLevel: 'low', 'review.decision': { $exists: false } },
  ] },
  all:       {},
};

const row = (d) => ({
  profileId: d.user?._id, user: d.user, classificationScore: pct(d.fakeProbability),
  riskLevel: d.riskLevel, status: ProfileRiskScore.statusOf(d), analyzedAt: d.analyzedAt,
});

// GET /api/admin/fake-profiles/stats
exports.stats = wrap(async (req, res) => {
  const [analyzed, needsReview, mediumRisk, profilesClear] = await Promise.all([
    ProfileRiskScore.countDocuments(),
    ProfileRiskScore.countDocuments({ riskLevel: 'high', 'review.decision': { $exists: false } }),
    ProfileRiskScore.countDocuments({ riskLevel: 'medium', 'review.decision': { $exists: false } }),
    ProfileRiskScore.countDocuments({ riskLevel: 'low', 'review.decision': { $ne: 'confirmed_fake' } }),
  ]);
  res.json({
    profilesAnalyzed: analyzed, needsReview, mediumRisk, profilesClear, analysisRun: fp.analysisState(),
  });
});

// GET /api/admin/fake-profiles?status=open|flagged|confirmed|cleared|all   -> the M29 table, highest score first
exports.list = wrap(async (req, res) => {
  const filter = FILTERS[req.query.status] || FILTERS.open;
  const docs = await ProfileRiskScore.find(filter).sort({ fakeProbability: -1 }).limit(100)
    .populate('user', 'name email avatarUrl role createdAt').lean();
  res.json({ profiles: docs.filter((d) => d.user).map(row) });
});

// POST /api/admin/fake-profiles/run   "Run Analysis": scores every user in the background
exports.run = wrap(async (req, res) => { res.status(202).json({ run: fp.startAnalysisRun() }); });

// GET /api/admin/fake-profiles/run/status
exports.runStatus = wrap(async (req, res) => { res.json({ run: fp.analysisState() }); });

// GET /api/admin/fake-profiles/:id   -> "View Report" (id = the user id)
exports.getOne = wrap(async (req, res) => {
  if (badId(req, res)) return;
  const score = await ProfileRiskScore.findOne({ user: req.params.id })
    .populate('user', 'name email avatarUrl role createdAt bio').lean();
  if (!score) return res.status(404).json({ message: 'This profile has not been analyzed yet.' });
  res.json({ report: { ...score, classificationScore: pct(score.fakeProbability), status: ProfileRiskScore.statusOf(score) } });
});

// POST /api/admin/fake-profiles/:id/analyze   scores one user again
exports.analyzeOne = wrap(async (req, res) => {
  if (badId(req, res)) return;
  const user = await User.findById(req.params.id);
  if (!user) return res.status(404).json({ message: 'User not found.' });
  try {
    const doc = await fp.analyzeUser(user);
    res.json({ report: { ...doc.toObject(), classificationScore: pct(doc.fakeProbability), status: ProfileRiskScore.statusOf(doc) } });
  } catch (err) { aiDown(res, err); }
});

// POST /api/admin/fake-profiles/:id/review   body: { decision: 'cleared' | 'confirmed_fake', note }
exports.review = wrap(async (req, res) => {
  if (badId(req, res)) return;
  const decision = req.body?.decision;
  if (!['cleared', 'confirmed_fake'].includes(decision)) return res.status(400).json({ message: "decision must be 'cleared' or 'confirmed_fake'." });
  const doc = await ProfileRiskScore.findOneAndUpdate({ user: req.params.id },
    { $set: { review: { decision, by: req.user._id, at: new Date(), note: note(req) } } }, { returnDocument: 'after' });
  if (!doc) return res.status(404).json({ message: 'This profile has not been analyzed yet.' });
  res.json({ report: doc });
});
