jest.mock('../src/models/User', () => ({
  findOne: jest.fn(),
  updateOne: jest.fn(),
}));
jest.mock('../src/models/PlatformSettings', () => ({ findOne: jest.fn() }));
jest.mock('../src/models/ClientProfile', () => ({}));
jest.mock('../src/middleware/authMiddleware', () => ({
  protect: (req, res, next) => next(),
}));
jest.mock('../src/utils/userPayload', () => ({ buildUserPayload: jest.fn() }));
jest.mock('../src/services/emailService', () => ({
  sendOtpEmail: jest.fn(),
  sendPasswordResetEmail: jest.fn(),
  sendVerifiedEmail: jest.fn(),
}));
jest.mock('../src/services/contentModerationService', () => ({
  clearExpiredSuspension: jest.fn(async (user) => user),
  moderateContent: jest.fn(),
}));
jest.mock('../src/controllers/clientController', () => ({ registerClient: jest.fn() }));
jest.mock('../src/validators/clientValidator', () => ({ registerClientValidator: [] }));
jest.mock('../src/middleware/validate', () => ({ validateRequest: (req, res, next) => next() }));
jest.mock('../src/services/fakeProfileService', () => ({ scheduleProfileAnalysis: jest.fn() }));
jest.mock('../src/controllers/authController', () => ({
  githubConnect: jest.fn(),
  githubCallback: jest.fn(),
  getGitHubData: jest.fn(),
}));
jest.mock('passport', () => ({
  authenticate: jest.fn(() => (req, res, next) => next()),
}));
jest.mock('bcryptjs', () => ({ compare: jest.fn() }));

const express = require('express');
const request = require('supertest');
const User = require('../src/models/User');
const bcrypt = require('bcryptjs');
const { moderateContent } = require('../src/services/contentModerationService');
const authRoutes = require('../src/routes/authRoutes');

const app = express();
app.use(express.json());
app.use('/api/auth', authRoutes);

function makeUser(overrides = {}) {
  return {
    _id: '507f1f77bcf86cd799439011',
    email: 'person@example.test',
    password: 'stored-hash',
    role: 'client',
    status: 'active',
    isVerified: true,
    isSuspended: false,
    loginAttempts: 0,
    lockUntil: null,
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  User.updateOne.mockResolvedValue({ acknowledged: true });
});

afterEach(() => {
  expect(moderateContent).not.toHaveBeenCalled();
});

test('wrong password returns invalid credentials without moderation redirect data', async () => {
  User.findOne.mockResolvedValue(makeUser());
  bcrypt.compare.mockResolvedValue(false);

  const response = await request(app)
    .post('/api/auth/login')
    .send({ email: 'person@example.test', password: 'wrong-password' });

  expect(response.status).toBe(401);
  expect(response.body).toMatchObject({
    code: 'INVALID_CREDENTIALS',
    message: 'Invalid email or password.',
  });
  expect(response.body.suspension).toBeUndefined();
  expect(User.updateOne).toHaveBeenCalledWith(
    { _id: '507f1f77bcf86cd799439011' },
    { $set: { loginAttempts: 1, lockUntil: null } },
  );
});

test('active account lock returns its remaining time', async () => {
  const lockedUntil = new Date(Date.now() + 10 * 60 * 1000);
  User.findOne.mockResolvedValue(makeUser({ lockUntil: lockedUntil }));

  const response = await request(app)
    .post('/api/auth/login')
    .send({ email: 'person@example.test', password: 'password' });

  expect(response.status).toBe(423);
  expect(response.body.code).toBe('ACCOUNT_LOCKED');
  expect(response.body.message).toMatch(/Try again in \d+ minute/);
  expect(response.body.lockedUntil).toBe(lockedUntil.toISOString());
  expect(bcrypt.compare).not.toHaveBeenCalled();
});

test('the fifth failed attempt returns a lock response immediately', async () => {
  User.findOne.mockResolvedValue(makeUser({ loginAttempts: 4 }));
  bcrypt.compare.mockResolvedValue(false);

  const response = await request(app)
    .post('/api/auth/login')
    .send({ email: 'person@example.test', password: 'wrong-password' });

  expect(response.status).toBe(423);
  expect(response.body.code).toBe('ACCOUNT_LOCKED');
  expect(response.body.retryAfterSeconds).toBe(15 * 60);
});

test('unverified email has an explicit verification response', async () => {
  User.findOne.mockResolvedValue(makeUser({ isVerified: false }));
  bcrypt.compare.mockResolvedValue(true);

  const response = await request(app)
    .post('/api/auth/login')
    .send({ email: 'person@example.test', password: 'password' });

  expect(response.status).toBe(403);
  expect(response.body).toMatchObject({
    code: 'EMAIL_VERIFICATION_REQUIRED',
    userId: '507f1f77bcf86cd799439011',
    email: 'person@example.test',
    role: 'client',
  });
});

test('moderation suspension has a distinct response code', async () => {
  User.findOne.mockResolvedValue(makeUser({
    status: 'suspended',
    isSuspended: true,
    suspensionSource: 'moderation',
    suspendedUntil: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
  }));
  bcrypt.compare.mockResolvedValue(true);

  const response = await request(app)
    .post('/api/auth/login')
    .send({ email: 'person@example.test', password: 'password' });

  expect(response.status).toBe(403);
  expect(response.body.code).toBe('MODERATION_SUSPENDED');
  expect(response.body.suspension.source).toBe('moderation');
});

test('administrator suspension has a distinct response code', async () => {
  User.findOne.mockResolvedValue(makeUser({
    status: 'suspended',
    isSuspended: true,
    suspensionSource: 'admin',
  }));
  bcrypt.compare.mockResolvedValue(true);

  const response = await request(app)
    .post('/api/auth/login')
    .send({ email: 'person@example.test', password: 'password' });

  expect(response.status).toBe(403);
  expect(response.body.code).toBe('ADMIN_ACCOUNT_SUSPENDED');
  expect(response.body.suspension.source).toBe('admin');
});

test('removed account returns a distinct response code', async () => {
  User.findOne.mockResolvedValue(makeUser({
    status: 'removed',
    isSuspended: false,
  }));
  bcrypt.compare.mockResolvedValue(true);

  const response = await request(app)
    .post('/api/auth/login')
    .send({ email: 'person@example.test', password: 'password' });

  expect(response.status).toBe(403);
  expect(response.body.code).toBe('ACCOUNT_REMOVED');
  expect(response.body.accountStatus).toBe('removed');
});
