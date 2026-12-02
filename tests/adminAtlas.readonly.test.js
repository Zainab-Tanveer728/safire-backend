require('dotenv').config({ quiet: true });

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

const mongoUri = process.env.MONGO_URI;
const jwtSecret = process.env.JWT_SECRET;

test('read-only admin dashboard smoke test against the configured MongoDB Atlas database', {
  skip: !mongoUri || !jwtSecret,
  timeout: 60000,
}, async (t) => {
  try {
    await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 10000 });
  } catch {
    throw new Error('Could not connect to the configured MongoDB database. Connection details are suppressed.');
  }

  let app;
  let server;
  let User;
  let stopChangeStream;

  t.after(async () => {
    if (stopChangeStream) await stopChangeStream();
    if (app?.get('io')) await new Promise((resolve) => app.get('io').close(() => resolve()));
    await mongoose.disconnect();
  });

  ({ app, server } = require('../src/app'));
  User = require('../src/models/User');
  const { startAdminDashboardChangeStream, stopAdminDashboardChangeStream } = require('../src/socket/adminDashboardEvents');
  stopChangeStream = stopAdminDashboardChangeStream;

  const admin = await User.findOne({
    role: 'admin',
    status: { $nin: ['suspended', 'removed'] },
    isSuspended: { $ne: true },
  }).select('_id').lean();
  assert.ok(admin, 'Atlas must contain an active admin account for authenticated endpoint checks');

  const token = jwt.sign({ userId: String(admin._id), role: 'admin' }, jwtSecret, { expiresIn: '5m' });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, resolve);
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  startAdminDashboardChangeStream(app.get('io'));

  for (const path of [
    '/api/admin/dashboard/stats',
    '/api/admin/dashboard/activity?days=14',
    '/api/admin/users?page=1&limit=5',
    '/api/admin/system/health',
    '/api/admin/reports/export.csv?type=users',
  ]) {
    const response = await fetch(`${baseUrl}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(response.status, 200, `Admin endpoint failed: ${path}`);
    if (path.includes('/system/health')) {
      const health = await response.json();
      assert.equal(health.components.database.status, 'connected');
      console.log('[Live Atlas health]', JSON.stringify({
        overall: health.overall,
        database: health.components.database.status,
        behaviorAi: health.components.behaviorAi.status,
        behaviorAiMessage: health.components.behaviorAi.message || null,
        groq: health.components.groq.status,
        groqMessage: health.components.groq.message || null,
        dashboardEvents: health.dashboardEvents,
      }));
    } else if (path.includes('export.csv')) {
      assert.match(response.headers.get('content-type'), /text\/csv/);
      assert.match(await response.text(), /email/);
    } else {
      const data = await response.json();
      assert.ok(data && typeof data === 'object');
    }
  }
});
