require('dotenv').config();

const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');

function isolatedTestUri() {
  if (process.env.MONGO_TEST_URI) return process.env.MONGO_TEST_URI;
  if (!process.env.MONGO_URI) return null;
  try {
    const uri = new URL(process.env.MONGO_URI);
    const sourceDatabase = decodeURIComponent(uri.pathname.split('/').filter(Boolean)[0] || '');
    if (!sourceDatabase) return null;
    uri.pathname = `/${encodeURIComponent(`${sourceDatabase}_test`)}`;
    return uri.toString();
  } catch {
    return null;
  }
}

const mongoTestUri = isolatedTestUri();
const jwtSecret = process.env.JWT_SECRET;

test('admin workflows use live Atlas data in an isolated test database', {
  skip: !mongoTestUri || !jwtSecret,
  timeout: 60000,
}, async (t) => {
  const parsedUri = new URL(mongoTestUri);
  const databaseName = decodeURIComponent(parsedUri.pathname.split('/').filter(Boolean)[0] || '');
  assert.match(databaseName, /(?:_test|-test)$/i, 'MONGO_TEST_URI must target a database ending in _test or -test');

  try {
    await mongoose.connect(mongoTestUri, { serverSelectionTimeoutMS: 10000 });
  } catch {
    throw new Error('Could not connect to MONGO_TEST_URI. Connection details are suppressed.');
  }

  const { app, server } = require('../src/app');
  const User = require('../src/models/User');
  const Job = require('../src/models/Job');
  const Project = require('../src/models/Project');
  const Review = require('../src/models/Review');
  const FreelancerSafetyReport = require('../src/models/FreelancerSafetyReport');
  const AdminAuditLog = require('../src/models/AdminAuditLog');
  const PlatformSettings = require('../src/models/PlatformSettings');
  const { startAdminDashboardChangeStream, stopAdminDashboardChangeStream } = require('../src/socket/adminDashboardEvents');

  const createdUsers = [];
  const createdJobs = [];
  const createdProjects = [];
  const createdReviews = [];
  const createdSafetyReports = [];
  let settingsBeforeTest;
  let settingsCreatedByTest = false;
  let baseUrl;
  let adminToken;
  let ioClosed = false;

  t.after(async () => {
    await stopAdminDashboardChangeStream();
    if (server.listening && !ioClosed) {
      await new Promise((resolve) => app.get('io').close(() => resolve()));
      ioClosed = true;
    } else if (!ioClosed) {
      await new Promise((resolve) => app.get('io').close(() => resolve()));
      ioClosed = true;
    }

    await Promise.all([
      createdSafetyReports.length && FreelancerSafetyReport.deleteMany({ _id: { $in: createdSafetyReports } }),
      createdReviews.length && Review.deleteMany({ _id: { $in: createdReviews } }),
      createdProjects.length && Project.deleteMany({ _id: { $in: createdProjects } }),
      createdJobs.length && Job.deleteMany({ _id: { $in: createdJobs } }),
      createdUsers.length && AdminAuditLog.deleteMany({ adminId: { $in: createdUsers } }),
      createdUsers.length && User.deleteMany({ _id: { $in: createdUsers } }),
    ].filter(Boolean));

    if (settingsBeforeTest) {
      await PlatformSettings.findOneAndUpdate(
        { key: 'global' },
        {
          $set: {
            registrationEnabled: settingsBeforeTest.registrationEnabled,
            maintenanceMode: settingsBeforeTest.maintenanceMode,
            featureFlags: settingsBeforeTest.featureFlags,
            updatedBy: settingsBeforeTest.updatedBy,
          },
        },
      );
    } else if (settingsCreatedByTest) {
      await PlatformSettings.deleteOne({ key: 'global' });
    }
    await mongoose.disconnect();
  });

  settingsBeforeTest = await PlatformSettings.findOne({ key: 'global' }).lean();
  const adminPassword = 'atlas-test-password';
  const admin = await User.createAdmin({
    name: 'Atlas Integration Admin',
    email: `admin-${Date.now()}@example.invalid`,
    hashedPassword: await bcrypt.hash(adminPassword, 10),
  });
  createdUsers.push(admin._id);
  const client = await User.create({
    name: 'Atlas Integration Client',
    email: `client-${Date.now()}@example.invalid`,
    role: 'client',
    status: 'active',
    isVerified: true,
  });
  createdUsers.push(client._id);
  const freelancer = await User.create({
    name: 'Atlas Integration Freelancer',
    email: `freelancer-${Date.now()}@example.invalid`,
    role: 'freelancer',
    status: 'active',
    isVerified: true,
  });
  createdUsers.push(freelancer._id);
  const job = await Job.create({
    client: client._id,
    title: `Atlas admin test job ${Date.now()}`,
    description: 'Temporary integration-test listing.',
    status: 'open',
  });
  createdJobs.push(job._id);
  const project = await Project.create({
    client: client._id,
    freelancer: freelancer._id,
    title: `Atlas admin test project ${Date.now()}`,
    status: 'completed',
    completedAt: new Date(),
  });
  createdProjects.push(project._id);
  const review = await Review.create({
    project: project._id,
    reviewer: client._id,
    reviewee: freelancer._id,
    revieweeRole: 'freelancer',
    rating: 5,
    published: true,
    publishAt: new Date(),
  });
  createdReviews.push(review._id);
  const safetyReport = await FreelancerSafetyReport.create({
    freelancer: freelancer._id,
    reporter: client._id,
    category: 'other',
    details: 'Temporary report for admin integration test.',
  });
  createdSafetyReports.push(safetyReport._id);

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, resolve);
  });
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
  startAdminDashboardChangeStream(app.get('io'));

  async function adminRequest(path, options = {}) {
    return fetch(`${baseUrl}${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${adminToken}`,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
      },
    });
  }

  const loginResponse = await fetch(`${baseUrl}/api/auth/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: admin.email, password: adminPassword }),
  });
  assert.equal(loginResponse.status, 200);
  const loginResult = await loginResponse.json();
  assert.equal(loginResult.user.role, 'admin');
  adminToken = loginResult.token;

  const nonAdminLoginResponse = await fetch(`${baseUrl}/api/auth/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: client.email, password: 'not-a-client-password' }),
  });
  assert.equal(nonAdminLoginResponse.status, 401);

  const statsResponse = await adminRequest('/api/admin/dashboard/stats');
  assert.equal(statsResponse.status, 200);
  const stats = await statsResponse.json();
  assert.ok(stats.totalUsers >= 2);
  assert.ok(stats.completedProjects >= 1);
  assert.ok(stats.pendingSafetyReports >= 1);

  const activityResponse = await adminRequest('/api/admin/dashboard/activity?days=14');
  assert.equal(activityResponse.status, 200);
  const activity = await activityResponse.json();
  assert.equal(activity.timeline.length, 14);
  assert.ok(activity.timeline.reduce((total, day) => total + day.jobs, 0) >= 1);
  assert.ok(activity.recentActivity.some((item) => item.message.includes(job.title)));

  const profileResponse = await adminRequest(`/api/admin/users/${freelancer._id}`);
  assert.equal(profileResponse.status, 200);
  const profile = await profileResponse.json();
  assert.equal(profile.projectCount, 1);
  assert.equal(profile.completedProjectCount, 1);
  assert.equal(profile.successRate, 100);
  assert.equal(profile.avgRating, 5);

  const settingsResponse = await adminRequest('/api/admin/settings');
  assert.equal(settingsResponse.status, 200);
  const settings = await settingsResponse.json();
  settingsCreatedByTest = !settingsBeforeTest;
  const settingsUpdateResponse = await adminRequest('/api/admin/settings', {
    method: 'PATCH',
    body: JSON.stringify({ registrationEnabled: !settings.settings.registrationEnabled }),
  });
  assert.equal(settingsUpdateResponse.status, 200);
  assert.equal((await settingsUpdateResponse.json()).settings.registrationEnabled, !settings.settings.registrationEnabled);

  const hideResponse = await adminRequest(`/api/admin/jobs/${job._id}/moderate`, {
    method: 'POST',
    body: JSON.stringify({ action: 'hide', reason: 'Temporary integration test moderation.' }),
  });
  assert.equal(hideResponse.status, 200);
  assert.equal((await Job.findById(job._id).lean()).moderationStatus, 'hidden');

  const restoreResponse = await adminRequest(`/api/admin/jobs/${job._id}/moderate`, {
    method: 'POST',
    body: JSON.stringify({ action: 'restore' }),
  });
  assert.equal(restoreResponse.status, 200);
  assert.equal((await Job.findById(job._id).lean()).moderationStatus, 'visible');

  const exportResponse = await adminRequest('/api/admin/reports/export.csv?type=users');
  assert.equal(exportResponse.status, 200);
  assert.match(exportResponse.headers.get('content-type'), /text\/csv/);
  assert.match(await exportResponse.text(), /email/);

  const healthResponse = await adminRequest('/api/admin/system/health');
  assert.equal(healthResponse.status, 200);
  const health = await healthResponse.json();
  assert.equal(health.components.database.status, 'connected');
  assert.ok(['healthy', 'degraded'].includes(health.overall));
});
