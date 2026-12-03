// src/services/moduleFourSignals.js
// Module 4 (FE-3 and FE-4): collects the numbers the AI needs about ONE user.
//
// Profile and activity signals are calculated from saved user, job, and application-message data.
// Payment, feedback, and anomaly signals remain placeholders until those sources are available.
const mongoose = require('mongoose');
const Job = require('../models/Job');
const JobApplication = require('../models/JobApplication');

const clamp01 = (n) => Math.max(0, Math.min(1, Number(n) || 0));
const round2 = (n) => Math.round(n * 100) / 100;

// ── the 13 numbers the Random Forest was trained on ─────────────────────────
// `user` must be a Mongoose document (not .lean()), because profileCompletionPercent is a virtual.
function buildProfileFeatures(user, activity = {}) {
  const ageDays = Math.max(0, (Date.now() - new Date(user.createdAt || Date.now()).getTime()) / 86400000);
  return {
    profile_completeness: round2(clamp01((user.profileCompletionPercent || 0) / 100)),
    account_age_days: round2(ageDays),
    has_photo: !!user.avatarUrl,
    payment_verified: !!user.paymentVerified,
    email_verified: !!user.isVerified,
    github_linked: !!(user.githubUsername || user.githubUrl || user.githubId),
    linkedin_linked: !!user.linkedinUrl,
    bio_length: (user.bio || '').length,
    skills_count: user.skills?.length || 0,
    posting_frequency: Math.min(10, Math.max(0, Number(activity.posting_frequency) || 0)),
    messages_per_day: Math.min(150, Math.max(0, Number(activity.messages_per_day) || 0)),
    external_link_ratio: clamp01(activity.external_link_ratio),
    msg_similarity: clamp01(activity.msg_similarity),
  };
}

// ── REAL: scam risk of the jobs this user posted (feature 1 results) ────────
// 1 if an admin confirmed any of their posts as a scam, else the average scam probability. null = no scanned jobs.
async function getScamRisk(userId) {
  const [r] = await Job.aggregate([
    { $match: { client: new mongoose.Types.ObjectId(String(userId)), 'scamScan.status': 'scanned' } },
    { $group: {
      _id: null,
      avg: { $avg: '$scamScan.probability' },
      confirmed: { $sum: { $cond: [{ $eq: ['$scamScan.review.decision', 'confirmed_scam'] }, 1, 0] } },
    } },
  ]);
  if (!r) return null;
  return r.confirmed > 0 ? 1 : clamp01(r.avg);
}

function averageMessageSimilarity(texts) {
  const tokenSets = texts.map((text) => new Set(String(text || '').toLowerCase().match(/[a-z0-9]{3,}/g) || []))
    .filter((tokens) => tokens.size >= 4);
  if (tokenSets.length < 2) return 0;

  let total = 0;
  let pairs = 0;
  for (let i = 0; i < tokenSets.length; i += 1) {
    for (let j = i + 1; j < tokenSets.length; j += 1) {
      let intersection = 0;
      for (const token of tokenSets[i]) if (tokenSets[j].has(token)) intersection += 1;
      const union = tokenSets[i].size + tokenSets[j].size - intersection;
      total += union ? intersection / union : 0;
      pairs += 1;
    }
  }
  return round2(total / pairs);
}

async function getActivity(user) {
  const userId = new mongoose.Types.ObjectId(String(user._id));
  const accountAgeDays = Math.max(1, (Date.now() - new Date(user.createdAt || Date.now()).getTime()) / 86400000);
  const windowDays = Math.min(30, accountAgeDays);
  const since = new Date(Date.now() - windowDays * 86400000);
  const isClient = user.role === 'client';

  const [postingCount, jobIds] = await Promise.all([
    isClient
      ? Job.countDocuments({ client: userId, status: { $ne: 'draft' }, createdAt: { $gte: since } })
      : JobApplication.countDocuments({ freelancer: userId, status: { $ne: 'invited' }, createdAt: { $gte: since } }),
    isClient ? Job.distinct('_id', { client: userId }) : Promise.resolve(null),
  ]);
  const applicationFilter = isClient ? { job: { $in: jobIds } } : { freelancer: userId };
  const [messageData] = await JobApplication.aggregate([
    { $match: applicationFilter },
    { $unwind: '$messages' },
    { $match: {
      'messages.sender': userId,
      'messages.system': { $ne: true },
      'messages.createdAt': { $gte: since },
    } },
    { $facet: {
      summary: [{ $group: {
        _id: null,
        count: { $sum: 1 },
        withLinks: { $sum: { $cond: [
          { $regexMatch: { input: { $ifNull: ['$messages.text', ''] }, regex: 'https?://|www\\.', options: 'i' } },
          1,
          0,
        ] } },
      } }],
      samples: [
        { $sort: { 'messages.createdAt': -1 } },
        { $limit: 100 },
        { $project: { _id: 0, text: '$messages.text' } },
      ],
    } },
  ]);
  const summary = messageData?.summary?.[0] || { count: 0, withLinks: 0 };
  const messageCount = summary.count || 0;
  const texts = (messageData?.samples || []).map((sample) => sample.text);

  return {
    posting_frequency: round2(postingCount / windowDays),
    messages_per_day: round2(messageCount / windowDays),
    external_link_ratio: messageCount ? round2(summary.withLinks / messageCount) : 0,
    msg_similarity: averageMessageSimilarity(texts),
  };
}

// ── TODO 2: anomaly score from FE-2 (your friend's feature), 0 = normal, 1 = very strange. null = not available ──
async function getAnomalyScore(/* userId */) {
  return null;
}

// ── TODO 3: payment history ─────────────────────────────────────────────────
async function getPaymentStats(/* userId */) {
  return { total_payments: 0, disputed_payments: 0 };
}

// ── TODO 4: ratings and complaints (reviews, disputes) ──────────────────────
async function getFeedbackStats(/* userId */) {
  return { ratings_count: 0, average_rating: 0, complaints_count: 0 };
}

module.exports = { buildProfileFeatures, getScamRisk, getActivity, getAnomalyScore, getPaymentStats, getFeedbackStats };