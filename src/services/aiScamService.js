// src/services/aiScamService.js
// Module 4 (FE-1): asks the Python AI service (safire-ai, port 8001) whether a job post looks like a scam.
//   POST {AI_SERVICE_URL}/scam/classify-job
// Same settings as aiProposalService.js: AI_SERVICE_URL, AI_API_KEY (+ AI_API_KEY_HEADER). Needs Node 18+.
const AI_URL = process.env.AI_SERVICE_URL || 'http://localhost:8001';
const TIMEOUT_MS = Number(process.env.SCAM_SCAN_TIMEOUT_MS) || 20000;   // the model answers in about a second

function aiHeaders() {
  const h = { 'Content-Type': 'application/json' };
  if (process.env.AI_API_KEY) h[process.env.AI_API_KEY_HEADER || 'X-API-Key'] = process.env.AI_API_KEY;
  return h;
}

// job: { title, description, skills, additionalRequirements, screeningQuestions, companyProfile }
// Returns { probability, riskLevel, riskReason, recommendedAction, suspiciousPhrases, signalCounts }
// Throws if the AI service is down, slow or rejects the call (the caller decides what to do then).
async function scanJobPost(job) {
  const questions = (job.screeningQuestions || []).map((q) => (typeof q === 'string' ? q : q?.question)).filter(Boolean);
  const requirements = [(job.skills || []).join(', '), job.additionalRequirements, ...questions]
    .filter(Boolean).join('. ');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${AI_URL}/scam/classify-job`, {
      method: 'POST',
      headers: aiHeaders(),
      signal: controller.signal,
      body: JSON.stringify({
        title: String(job.title || ''),
        company_profile: String(job.companyProfile || ''),
        description: String(job.description || ''),
        requirements,
        benefits: '',
      }),
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) throw new Error('AI service rejected the API key (check AI_API_KEY and AI_SERVICE_KEY)');
      const detail = await res.text();
      throw new Error(`AI service error ${res.status}: ${detail.slice(0, 200)}`);
    }
    const d = await res.json();
    if (typeof d.scam_probability !== 'number' || !d.risk_level) throw new Error('AI service returned an unexpected scam result');
    const ruleScore = Number.isFinite(d.rule_score) ? d.rule_score : 0;
    return {
      probability: d.scam_probability,
      ruleScore,
      riskScore: Number.isFinite(d.risk_score) ? d.risk_score : Math.max(d.scam_probability, ruleScore),
      riskLevel: d.risk_level,
      riskReason: d.risk_reason || 'none',
      recommendedAction: d.recommended_action,
      suspiciousPhrases: (d.suspicious_phrases || []).map((p) => ({ phrase: p.phrase, category: p.category })),
      signalCounts: d.signal_counts || {},
    };
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('AI service timed out');
    if (err.cause?.code === 'ECONNREFUSED' || err.message === 'fetch failed') throw new Error('AI service is not running');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { scanJobPost };