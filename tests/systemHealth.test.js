const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const mongoose = require('mongoose');
const { checkAiServices, checkDatabase } = require('../src/services/systemHealthService');

const originalGet = axios.get;
const originalDb = mongoose.connection.db;
const originalBehaviorUrl = process.env.BEHAVIOR_AI_URL;
const originalBehaviorKey = process.env.BEHAVIOR_API_KEY;
const originalGroqKey = process.env.GROQ_API_KEY;

test.after(() => {
  axios.get = originalGet;
  mongoose.connection.db = originalDb;
  if (originalBehaviorUrl === undefined) delete process.env.BEHAVIOR_AI_URL;
  else process.env.BEHAVIOR_AI_URL = originalBehaviorUrl;
  if (originalBehaviorKey === undefined) delete process.env.BEHAVIOR_API_KEY;
  else process.env.BEHAVIOR_API_KEY = originalBehaviorKey;
  if (originalGroqKey === undefined) delete process.env.GROQ_API_KEY;
  else process.env.GROQ_API_KEY = originalGroqKey;
});

test('AI health check uses the authenticated AI status endpoint', async () => {
  process.env.BEHAVIOR_AI_URL = 'http://behavior-ai.test/';
  process.env.BEHAVIOR_API_KEY = 'test-key';
  axios.get = async (url, options) => {
    assert.equal(url, 'http://behavior-ai.test/api/behavior/health');
    assert.equal(options.headers['X-Behavior-Api-Key'], 'test-key');
    return {
      data: {
        behaviorAi: { status: 'connected', latencyMs: 8 },
        groq: { status: 'not_configured', latencyMs: null, message: 'Groq key is missing.' },
      },
    };
  };

  const result = await checkAiServices();
  assert.equal(result.behaviorAi.status, 'connected');
  assert.equal(result.behaviorAi.latencyMs, 8);
  assert.equal(result.groq.status, 'not_configured');
});

test('AI health check reports missing service configuration', async () => {
  delete process.env.BEHAVIOR_AI_URL;
  const result = await checkAiServices();
  assert.equal(result.behaviorAi.status, 'not_configured');
  assert.equal(result.groq.status, 'not_configured');
});

test('database health check pings MongoDB instead of trusting connection state', async () => {
  let pinged = false;
  mongoose.connection.db = {
    admin: () => ({
      ping: async () => {
        pinged = true;
      },
    }),
  };

  const result = await checkDatabase();
  assert.equal(pinged, true);
  assert.equal(result.status, 'connected');
});
