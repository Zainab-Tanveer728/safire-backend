const axios = require('axios');
const mongoose = require('mongoose');

const HEALTH_TIMEOUT_MS = 6000;

function timedOut(promise, timeoutMs = HEALTH_TIMEOUT_MS) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Health check timed out.')), timeoutMs);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}

function healthResult(status, latencyMs, message) {
  return {
    status,
    latencyMs,
    checkedAt: new Date(),
    ...(message ? { message } : {}),
  };
}

async function checkDatabase() {
  if (!mongoose.connection.db) return healthResult('disconnected', null, 'Database connection is not initialized.');
  const startedAt = Date.now();
  try {
    await timedOut(mongoose.connection.db.admin().ping());
    return healthResult('connected', Date.now() - startedAt);
  } catch {
    return healthResult('unavailable', Date.now() - startedAt, 'Database ping failed.');
  }
}

async function checkAiServices() {
  const baseUrl = process.env.BEHAVIOR_AI_URL?.replace(/\/+$/, '');
  const apiKey = process.env.BEHAVIOR_API_KEY;
  if (!baseUrl || !apiKey) {
    const result = healthResult('not_configured', null, 'Behavior AI URL or service key is missing.');
    return { behaviorAi: result, groq: result };
  }

  const startedAt = Date.now();
  try {
    const response = await axios.get(
      `${baseUrl}/api/behavior/health`,
      {
        headers: { 'X-Behavior-Api-Key': apiKey },
        timeout: HEALTH_TIMEOUT_MS,
      },
    );
    const behaviorAi = response.data?.behaviorAi;
    const groq = response.data?.groq;
    return {
      behaviorAi: behaviorAi?.status === 'connected'
        ? healthResult('connected', behaviorAi.latencyMs ?? Date.now() - startedAt)
        : healthResult('unexpected_response', Date.now() - startedAt, 'Behavior AI returned an unexpected health-check result.'),
      groq: groq?.status
        ? healthResult(groq.status, groq.latencyMs ?? null, groq.message)
        : healthResult('unexpected_response', null, 'Behavior AI did not return Groq health status.'),
    };
  } catch (error) {
    const status = error.response?.status === 401 ? 'unauthorized' : 'unavailable';
    const message = error.response?.status
      ? `Behavior AI returned HTTP ${error.response.status}.`
      : error.code === 'ECONNABORTED'
        ? 'Behavior AI health check timed out.'
        : 'Behavior AI could not be reached.';
    return {
      behaviorAi: healthResult(status, Date.now() - startedAt, message),
      groq: healthResult('unavailable', null, 'Groq status is unavailable because Behavior AI could not be reached.'),
    };
  }
}

module.exports = { checkDatabase, checkAiServices };
