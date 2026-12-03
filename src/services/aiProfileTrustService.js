// src/services/aiProfileTrustService.js
// Module 4 (FE-3 and FE-4): talks to the Python AI service (safire-ai, port 8001).
//   POST /fake-profile/analyze   POST /trust-score/compute
// Same settings as aiScamService.js: AI_SERVICE_URL, AI_API_KEY (+ AI_API_KEY_HEADER). Needs Node 18+.
const AI_URL = process.env.AI_SERVICE_URL || 'http://localhost:8001';
const TIMEOUT_MS = Number(process.env.AI_PROFILE_TIMEOUT_MS) || 30000;

function aiHeaders() {
  const h = { 'Content-Type': 'application/json' };
  if (process.env.AI_API_KEY) h[process.env.AI_API_KEY_HEADER || 'X-API-Key'] = process.env.AI_API_KEY;
  return h;
}

async function call(path, { method = 'POST', body } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${AI_URL}${path}`, {
      method, headers: aiHeaders(), signal: controller.signal,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) throw new Error('AI service rejected the API key (check AI_API_KEY and AI_SERVICE_KEY)');
      const detail = await res.text();
      throw new Error(`AI service error ${res.status}: ${detail.slice(0, 200)}`);
    }
    return await res.json();
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('AI service timed out');
    if (err.cause?.code === 'ECONNREFUSED' || err.message === 'fetch failed') throw new Error('AI service is not running');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// features: the 13 snake_case numbers from moduleFourSignals.buildProfileFeatures
async function analyzeProfile(userId, features) {
  const d = await call('/fake-profile/analyze', { body: { user_id: String(userId), ...features } });
  if (typeof d.fake_probability !== 'number' || !d.risk_level) throw new Error('AI service returned an unexpected fake-profile result');
  return {
    fakeProbability: d.fake_probability,
    riskLevel: d.risk_level,
    isFlagged: !!d.is_flagged,
    recommendedAction: d.recommended_action,
    redFlags: (d.red_flags || []).map((f) => ({ signal: f.signal, detail: f.detail })),
  };
}

// payload: snake_case, see safire-ai/models/trust_score_schemas.py
async function computeTrustScore(payload) {
  const d = await call('/trust-score/compute', { body: payload });
  if (typeof d.trust_score !== 'number' || !d.level) throw new Error('AI service returned an unexpected trust score');
  return {
    trustScore: d.trust_score,
    level: d.level,
    recommendedAction: d.recommended_action,
    components: (d.components || []).map((c) => ({ name: c.name, score: c.score, weight: c.weight, contribution: c.contribution })),
    alerts: (d.alerts || []).map((a) => ({ type: a.type, severity: a.severity, message: a.message })),
  };
}

module.exports = { analyzeProfile, computeTrustScore };