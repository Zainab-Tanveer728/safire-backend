// src/controllers/trustScoreController.js
// Module 4 (FE-4) admin side: M30 "Trust Score & Warning System".
// All routes are admin only (see routes/trustScoreRoutes.js).
const mongoose = require('mongoose');
const User = require('../models/User');
const ProfileRiskScore = require('../models/ProfileRiskScore');
const TrustAlert = require('../models/TrustAlert');
const TrustSetting = require('../models/TrustSetting');
const engine = require('../services/trustEngine');

const isId = (v) => mongoose.Types.ObjectId.isValid(v);
const wrap = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (err) { console.error('[Trust]', err.message); res.status(500).json({ message: 'Server error.' }); }
};
const badId = (req, res) => { if (!isId(req.params.id)) { res.status(400).json({ message: 'Invalid id.' }); return true; } return false; };
const SCORED = { role: { $in: ['freelancer', 'client'] }, 'trustScore.level': { $exists: true } };   // users scored by Module 4

// GET /api/admin/trust/overview   -> saved score counts and the number of open alerts
exports.overview = wrap(async (req, res) => {
  const [usersScored, byLevel, openAlerts] = await Promise.all([
    User.countDocuments(SCORED),
    User.aggregate([{ $match: SCORED }, { $group: { _id: '$trustScore.level', n: { $sum: 1 } } }]),
    TrustAlert.countDocuments({ status: 'open' }),
  ]);
  const levels = { trusted: 0, warning: 0, suspend: 0 };
  byLevel.forEach((l) => { if (l._id in levels) levels[l._id] = l.n; });
  res.json({
    usersScored,
    levels,
    openAlerts,
    run: engine.trustState(),
  });
});

// GET /api/admin/trust/users/:id   -> one user's saved score, open warnings and fake-profile result
exports.getUser = wrap(async (req, res) => {
  if (badId(req, res)) return;
  const user = await User.findById(req.params.id).select('name email role status trustScore').lean();
  if (!user) return res.status(404).json({ message: 'User not found.' });
  const [alerts, risk] = await Promise.all([
    TrustAlert.find({ user: user._id, status: 'open' }).sort({ createdAt: -1 }).lean(),
    ProfileRiskScore.findOne({ user: user._id }).select('fakeProbability riskLevel').lean(),
  ]);
  res.json({ user, alerts, fakeProfile: risk });
});

// POST /api/admin/trust/users/:id/recalculate   "Recalculate Score"
exports.recalculateOne = wrap(async (req, res) => {
  if (badId(req, res)) return;
  try { res.json({ result: await engine.recalculateUser(req.params.id) }); }
  catch (err) {
    if (err.message === 'User not found') return res.status(404).json({ message: 'User not found.' });
    res.status(502).json({ message: `The AI service could not calculate this score: ${err.message}` });
  }
});

// POST /api/admin/trust/recalculate-all   "Recalculate All": in the background, returns at once
exports.recalculateAll = wrap(async (req, res) => { res.status(202).json({ run: engine.startTrustRun() }); });

// GET /api/admin/trust/run/status
exports.runStatus = wrap(async (req, res) => { res.json({ run: engine.trustState() }); });

// GET /api/admin/trust/alerts?status=open|resolved|all&limit=20   -> active alerts and alert history
exports.alerts = wrap(async (req, res) => {
  const status = ['open', 'resolved', 'all'].includes(req.query.status) ? req.query.status : 'open';
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 20));
  const filter = status === 'all' ? {} : { status };
  const [alerts, total] = await Promise.all([
    TrustAlert.find(filter).populate('user', 'name email avatarUrl role').sort({ createdAt: -1 }).limit(limit).lean(),
    TrustAlert.countDocuments(filter),
  ]);
  res.json({ alerts, total });
});

// POST /api/admin/trust/alerts/:id/resolve
exports.resolveAlert = wrap(async (req, res) => {
  if (badId(req, res)) return;
  const alert = await TrustAlert.findOneAndUpdate({ _id: req.params.id, status: 'open' },
    { $set: { status: 'resolved', resolvedBy: req.user._id, resolvedAt: new Date() } }, { returnDocument: 'after' });
  if (!alert) return res.status(409).json({ message: 'Only an open warning can be resolved.' });
  res.json({ alert });
});

// GET /api/admin/trust/config   -> warning and suspension rules
exports.getConfig = wrap(async (req, res) => {
  const s = await TrustSetting.getSettings();
  res.json({ warningThreshold: s.warningThreshold, suspendThreshold: s.suspendThreshold, autoSuspend: s.autoSuspend });
});

// PUT /api/admin/trust/config   body: { warningThreshold, suspendThreshold, autoSuspend }
exports.saveConfig = wrap(async (req, res) => {
  const current = await TrustSetting.getSettings();
  const warning = req.body?.warningThreshold !== undefined ? Number(req.body.warningThreshold) : current.warningThreshold;
  const suspend = req.body?.suspendThreshold !== undefined ? Number(req.body.suspendThreshold) : current.suspendThreshold;
  const ok = (n) => Number.isFinite(n) && n >= 0 && n <= 100;
  if (!ok(warning) || !ok(suspend)) return res.status(400).json({ message: 'Thresholds must be numbers from 0 to 100.' });
  if (suspend >= warning) return res.status(400).json({ message: 'The auto-suspend threshold must be lower than the warning threshold.' });
  current.warningThreshold = warning; current.suspendThreshold = suspend;
  if (typeof req.body?.autoSuspend === 'boolean') current.autoSuspend = req.body.autoSuspend;
  current.updatedBy = req.user._id;
  await current.save();
  res.json({ warningThreshold: current.warningThreshold, suspendThreshold: current.suspendThreshold, autoSuspend: current.autoSuspend });
});