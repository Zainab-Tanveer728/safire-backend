jest.mock('../src/models/User', () => ({
  find: jest.fn(),
  findById: jest.fn(),
  findOne: jest.fn(),
  findOneAndUpdate: jest.fn(),
  countDocuments: jest.fn(),
}));

jest.mock('../src/models/ContentModerationRecord', () => {
  let nextId = 0;
  const Model = jest.fn(function MockRecord(data) {
    nextId += 1;
    return {
      ...data,
      _id: nextId.toString(16).padStart(24, '0'),
      save: jest.fn(async function save() { return this; }),
      deleteOne: jest.fn().mockResolvedValue(undefined),
    };
  });
  Model.findById = jest.fn();
  Model.findOne = jest.fn();
  Model.findOneAndUpdate = jest.fn();
  Model.find = jest.fn();
  Model.countDocuments = jest.fn();
  return Model;
});

jest.mock('../src/models/AdminAuditLog', () => ({
  create: jest.fn().mockResolvedValue({}),
}));

jest.mock('../src/services/notificationService', () => ({
  notify: jest.fn().mockResolvedValue(null),
  notifyAdmins: jest.fn().mockResolvedValue([]),
}));

const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const User = require('../src/models/User');
const ModerationRecord = require('../src/models/ContentModerationRecord');
const AdminAuditLog = require('../src/models/AdminAuditLog');
const { notify, notifyAdmins } = require('../src/services/notificationService');
const { MODERATION_NOTIFICATION_TYPES, NOTIFICATION_CATALOG } = require('../src/utils/notificationCatalog');
const moderationController = require('../src/controllers/contentModerationController');
const terms = require('../src/data/contentModerationTerms');
const moderation = require('../src/services/contentModerationService');

const USER_ID = '507f1f77bcf86cd799439011';
const ADMIN_ID = '507f191e810c19729de860ea';
const cleanVerdict = { category: 'none', severity: 'none', reason: 'No policy concern identified.' };
const mildVerdict = { category: 'profanity', severity: 'mild', reason: 'Mild profanity detected.' };
const severeVerdict = { category: 'threat', severity: 'severe', reason: 'Threatening content detected.' };

function makeUser(overrides = {}) {
  return {
    _id: USER_ID,
    role: 'freelancer',
    status: 'active',
    isActive: true,
    isSuspended: false,
    moderationStrikes: [],
    moderationStrikeCount: 0,
    save: jest.fn(async function save() { return this; }),
    ...overrides,
  };
}

function makeRecord(overrides = {}) {
  return {
    _id: '507f1f77bcf86cd799439012',
    user: USER_ID,
    status: 'pending_review',
    strikeNumber: 1,
    category: 'profanity',
    severity: 'mild',
    sourceType: 'chat_message',
    save: jest.fn(async function save() { return this; }),
    ...overrides,
  };
}

function mockAtomicStrikeUpdates(user) {
  User.findOneAndUpdate.mockImplementation(async (filter, pipeline) => {
    expect(filter).toEqual({ _id: user._id, role: { $ne: 'admin' } });
    expect(Array.isArray(pipeline)).toBe(true);
    const strikeSet = pipeline[0].$set.moderationStrikes;
    const cutoff = strikeSet.$concatArrays[0].$filter.cond.$gte[1];
    const strike = strikeSet.$concatArrays[1][0];
    const recent = (user.moderationStrikes || []).filter((entry) => new Date(entry.issuedAt) >= cutoff);
    user.moderationStrikes = [...recent, strike];
    user.moderationStrikeCount = user.moderationStrikes.length;

    if (user.moderationStrikeCount === 3 && user.status !== 'suspended') {
      user.status = 'suspended';
      user.isSuspended = true;
      user.isActive = false;
      user.suspensionSource = 'moderation';
      user.suspendedUntil = new Date(strike.issuedAt.getTime() + 7 * 24 * 60 * 60 * 1000);
    }
    return { ...user, moderationStrikes: [...user.moderationStrikes] };
  });
}

function mockAtomicStrikeRemoval(user) {
  User.findOneAndUpdate.mockImplementation(async (_filter, pipeline) => {
    const recordId = pipeline[0].$set.moderationStrikes.$filter.cond.$and[1].$ne[1];
    user.moderationStrikes = user.moderationStrikes.filter((strike) => String(strike.record) !== String(recordId));
    user.moderationStrikeCount = user.moderationStrikes.length;
    return { ...user, moderationStrikes: [...user.moderationStrikes] };
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  moderation.clearUserRateLimits();
  delete process.env.CONTENT_MODERATION_USER_RATE_LIMIT_PER_MINUTE;
  delete process.env.CONTENT_MODERATION_STRIKE_DECAY_DAYS;
  delete process.env.CONTENT_MODERATION_SUSPENSION_DAYS;
  process.env.JWT_SECRET = 'test-secret';
});

test('normalizes symbols, repeated letters, and Unicode lookalikes', () => {
  expect(moderation.normalizeText('B@aad 4 5 0 1 3 7 8')).toBe('baaad a s o i e t b');
  expect(moderation.normalizeText('сlаss')).toBe('class');
});

test('registers user and admin moderation notifications in the shared catalog', () => {
  for (const type of MODERATION_NOTIFICATION_TYPES) {
    expect(NOTIFICATION_CATALOG[type]).toBeDefined();
    expect(typeof NOTIFICATION_CATALOG[type].build).toBe('function');
  }
  expect(NOTIFICATION_CATALOG.moderation_review_required.build({ appeal: true }).link)
    .toBe('/admin/community-moderation');
});

test('uses whole-word matches and the editable allow-list', () => {
  const wordList = {
    profanity: { severity: 'mild', english: ['bad'], romanUrdu: [] },
    harassment: { severity: 'severe', english: [], romanUrdu: [] },
    hate: { severity: 'severe', english: [], romanUrdu: [] },
    sexual: { severity: 'severe', english: [], romanUrdu: [] },
    threat: { severity: 'severe', english: [], romanUrdu: [] },
    allowlist: [],
    technicalAllowlist: [],
  };
  expect(moderation.findLocalViolation('That was b.a.a.d!', wordList)).toEqual({ category: 'profanity', severity: 'mild' });
  expect(moderation.findLocalViolation('That was baaad!', wordList)).toEqual({ category: 'profanity', severity: 'mild' });
  expect(moderation.findLocalViolation('badminton is a sport', wordList)).toBeNull();
  expect(moderation.findLocalViolation('Scunthorpe is a place', {
    ...wordList,
    profanity: { ...wordList.profanity, english: ['cunt'] },
    allowlist: ['Scunthorpe is a place'],
  })).toBeNull();
});

test('applies the technical allow-list only to software change-request text', () => {
  const technicalTerms = {
    profanity: { severity: 'mild', english: ['fork'], romanUrdu: [] },
    harassment: { severity: 'severe', english: [], romanUrdu: [] },
    hate: { severity: 'severe', english: [], romanUrdu: [] },
    sexual: { severity: 'severe', english: [], romanUrdu: [] },
    threat: { severity: 'severe', english: [], romanUrdu: [] },
    allowlist: [],
    technicalAllowlist: ['fork'],
  };
  expect(moderation.findLocalViolation('Fork this software repository.', technicalTerms, 'change_request_proposed_text')).toBeNull();
  expect(moderation.findLocalViolation('Fork this software repository.', technicalTerms, 'chat_message'))
    .toEqual({ category: 'profanity', severity: 'mild' });
});

test('keeps the approved local lexicon empty and checks non-empty text with Gemini', async () => {
  expect(moderation.findLocalViolation('A normal sentence')).toBeNull();
  expect(moderation.findLocalViolation('A normal sentence', terms)).toBeNull();
  expect(terms.profanity.english).toEqual([]);
  const classify = jest.fn().mockResolvedValue(cleanVerdict);
  const result = await moderation.evaluateText({
    userId: USER_ID,
    sourceType: 'chat_message',
    text: 'A normal sentence.',
    classify,
  });
  expect(result.allowed).toBe(true);
  expect(classify).toHaveBeenCalledWith('A normal sentence.', 'chat_message', USER_ID);
});

test('distinguishes mild and severe decisions', () => {
  expect(moderation.chooseViolation(null, mildVerdict)).toMatchObject({ category: 'profanity', severity: 'mild' });
  expect(moderation.chooseViolation(null, severeVerdict)).toMatchObject({ category: 'threat', severity: 'severe' });
  expect(moderation.chooseViolation(null, cleanVerdict)).toBeNull();
});

test.each([
  [cleanVerdict, true, undefined],
  [mildVerdict, false, 'mild'],
  [severeVerdict, false, 'severe'],
])('returns the expected outcome for a %s verdict', async (verdict, allowed, severity) => {
  const result = await moderation.evaluateText({
    userId: USER_ID,
    sourceType: 'chat_message',
    text: 'A reviewable sentence.',
    classify: jest.fn().mockResolvedValue(verdict),
  });
  expect(result.allowed).toBe(allowed);
  if (!allowed) expect(result.violation.severity).toBe(severity);
});

test('falls back to local rules when Gemini fails and logs no input text', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const localTerms = {
    ...terms,
    profanity: { ...terms.profanity, english: ['bad'] },
  };
  const result = await moderation.evaluateText({
    userId: USER_ID,
    sourceType: 'chat_message',
    text: 'This is bad.',
    terms: localTerms,
    classify: async () => { throw new Error('invalid response'); },
  });

  expect(result).toMatchObject({
    allowed: false,
    violation: { category: 'profanity', severity: 'mild', detectedBy: 'local_fallback' },
  });
  expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('This is bad.'));
  warn.mockRestore();
});

test('allows clean local text when Gemini fails and the lexicon is empty', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const result = await moderation.evaluateText({
    userId: USER_ID,
    sourceType: 'chat_message',
    text: 'A normal message.',
    classify: async () => { throw new Error('invalid response'); },
  });
  expect(result).toMatchObject({ allowed: true, layer2Failed: true });
  warn.mockRestore();
});

test('rejects invalid structured verdicts rather than treating them as clean', () => {
  expect(moderation.validateVerdict(cleanVerdict)).toBe(true);
  expect(moderation.validateVerdict({ ...cleanVerdict, unexpected: true })).toBe(false);
  expect(moderation.validateVerdict({ category: 'hate', severity: 'mild', reason: 'Invalid severity.' })).toBe(false);
});

test('returns a friendly error for text over 20,000 characters without calling Gemini', async () => {
  const classify = jest.fn();
  const result = await moderation.evaluateText({
    userId: USER_ID,
    sourceType: 'chat_message',
    text: 'x'.repeat(20001),
    classify,
  });
  expect(result).toMatchObject({
    allowed: false,
    status: 413,
    body: { message: expect.stringContaining('20,000 characters or fewer') },
  });
  expect(classify).not.toHaveBeenCalled();
});

test('applies strike warnings and a seven-day temporary suspension at strike three', async () => {
  const user = makeUser();
  User.findById.mockResolvedValue(user);
  mockAtomicStrikeUpdates(user);
  const now = new Date('2026-01-01T00:00:00.000Z');
  const classify = jest.fn().mockResolvedValue(mildVerdict);

  const first = await moderation.moderateContent({ userId: USER_ID, sourceType: 'chat_message', text: 'First flag.', classify, now });
  const second = await moderation.moderateContent({ userId: USER_ID, sourceType: 'chat_message', text: 'Second flag.', classify, now: new Date(+now + 1000) });
  const third = await moderation.moderateContent({ userId: USER_ID, sourceType: 'chat_message', text: 'Third flag.', classify, now: new Date(+now + 2000) });

  expect(first.body.moderation.strikeCount).toBe(1);
  expect(second.body.moderation.strikeCount).toBe(2);
  expect(second.body.message).toContain('final warning');
  expect(third.status).toBe(403);
  expect(user.status).toBe('suspended');
  expect(user.suspendedUntil.getTime() - new Date(+now + 2000).getTime()).toBe(7 * 24 * 60 * 60 * 1000);
  const actions = AdminAuditLog.create.mock.calls.map(([entry]) => entry.action);
  expect(actions).toContain('content_moderation_strike_issued');
  expect(actions).toContain('content_moderation_warning_sent');
  expect(actions).toContain('content_moderation_suspended');
  expect(notify).toHaveBeenCalledWith(USER_ID, expect.objectContaining({ type: 'content_moderation_suspension_started' }));
});

test('atomically assigns distinct strikes to concurrent abusive messages', async () => {
  const user = makeUser();
  User.findById.mockResolvedValue(user);
  mockAtomicStrikeUpdates(user);
  const classify = jest.fn().mockResolvedValue(mildVerdict);

  await Promise.all([
    moderation.moderateContent({ userId: USER_ID, sourceType: 'chat_message', text: 'First concurrent flag.', classify }),
    moderation.moderateContent({ userId: USER_ID, sourceType: 'chat_message', text: 'Second concurrent flag.', classify }),
  ]);

  const records = ModerationRecord.mock.results.map((result) => result.value);
  expect(records.map((record) => record.strikeNumber).sort()).toEqual([1, 2]);
  expect(user.moderationStrikes).toHaveLength(2);
  expect(user.moderationStrikeCount).toBe(2);
  expect(User.findOneAndUpdate).toHaveBeenCalledTimes(2);
  expect(User.findOneAndUpdate.mock.calls.every(([, update]) => Array.isArray(update))).toBe(true);
});

test('blocks admin content without issuing a strike or suspension', async () => {
  const user = makeUser({ role: 'admin' });
  User.findById.mockResolvedValue(user);
  const classify = jest.fn().mockResolvedValue(mildVerdict);

  const result = await moderation.moderateContent({
    userId: USER_ID,
    sourceType: 'chat_message',
    text: 'Flagged admin content.',
    classify,
  });

  expect(result.allowed).toBe(false);
  expect(user.moderationStrikes).toEqual([]);
  expect(user.status).toBe('active');
  expect(User.findOneAndUpdate).not.toHaveBeenCalled();
  expect(ModerationRecord.mock.results[0].value.strikeNumber).toBe(0);
  expect(AdminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
    action: 'content_moderation_admin_exempt',
  }));
});

test('expires only moderation suspensions with an end date', async () => {
  const now = new Date('2026-06-01T00:00:00.000Z');
  const adminSuspension = makeUser({
    status: 'suspended',
    suspensionSource: 'admin',
    suspendedUntil: new Date('2026-05-01T00:00:00.000Z'),
  });

  await moderation.clearExpiredSuspension(adminSuspension, now);
  expect(User.findOneAndUpdate).not.toHaveBeenCalled();
  expect(adminSuspension.status).toBe('suspended');

  const removedAccount = makeUser({
    status: 'removed',
    suspensionSource: 'moderation',
    suspendedUntil: new Date('2026-05-01T00:00:00.000Z'),
  });
  await moderation.clearExpiredSuspension(removedAccount, now);
  expect(User.findOneAndUpdate).not.toHaveBeenCalled();

  const moderatedSuspension = makeUser({
    status: 'suspended',
    suspensionSource: 'moderation',
    suspendedUntil: new Date('2026-05-01T00:00:00.000Z'),
  });
  const reactivated = makeUser({ status: 'active' });
  User.findOneAndUpdate.mockReturnValue({ select: jest.fn().mockResolvedValue(reactivated) });

  await moderation.clearExpiredSuspension(moderatedSuspension, now);

  expect(User.findOneAndUpdate).toHaveBeenCalledWith(
    expect.objectContaining({ suspensionSource: 'moderation', suspendedUntil: { $lte: now } }),
    expect.any(Object),
    expect.any(Object),
  );
  expect(reactivated.status).toBe('active');
});

test('expires strikes using the configured 90-day window', () => {
  process.env.CONTENT_MODERATION_STRIKE_DECAY_DAYS = '90';
  const now = new Date('2026-04-01T00:00:00.000Z');
  const current = { issuedAt: new Date('2026-03-15T00:00:00.000Z') };
  const expired = { issuedAt: new Date('2025-12-01T00:00:00.000Z') };
  expect(moderation.activeStrikes([current, expired], now)).toEqual([current]);
});

test('dismissing a false positive removes its strike and audits the admin action', async () => {
  const recordId = '507f1f77bcf86cd799439012';
  const user = makeUser({
    moderationStrikes: [
      { record: recordId, issuedAt: new Date(), category: 'profanity', severity: 'mild' },
      { record: '507f1f77bcf86cd799439013', issuedAt: new Date(), category: 'threat', severity: 'severe' },
    ],
  });
  const record = makeRecord({ _id: recordId });
  User.findById.mockResolvedValue(user);
  mockAtomicStrikeRemoval(user);
  ModerationRecord.findById.mockResolvedValue(record);

  await moderation.performAdminAction({ recordId, adminId: ADMIN_ID, action: 'dismiss' });

  expect(user.moderationStrikes).toHaveLength(1);
  expect(user.moderationStrikes[0].record).toBe('507f1f77bcf86cd799439013');
  expect(user.moderationStrikeCount).toBe(1);
  expect(record.status).toBe('dismissed');
  expect(AdminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
    actorType: 'admin',
    action: 'content_moderation_dismissed',
    metadata: expect.objectContaining({ strikeRemoved: true }),
  }));
  expect(notify).toHaveBeenCalledWith(USER_ID, expect.objectContaining({
    type: 'content_moderation_dismissed',
  }));
});

test('an admin warning sends notice only and does not create a strike', async () => {
  const record = makeRecord();
  const user = makeUser({ moderationStrikes: [{ record: record._id, issuedAt: new Date(), category: 'profanity', severity: 'mild' }] });
  User.findById.mockResolvedValue(user);
  ModerationRecord.findById.mockResolvedValue(record);

  await moderation.performAdminAction({ recordId: record._id, adminId: ADMIN_ID, action: 'warn' });

  expect(user.moderationStrikes).toHaveLength(1);
  expect(user.save).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledWith(USER_ID, expect.objectContaining({ type: 'content_moderation_admin_warning' }));
  expect(AdminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({ action: 'content_moderation_admin_warning' }));
});

test('admin suspension and reactivation are audited and notified', async () => {
  const record = makeRecord();
  const user = makeUser();
  User.findById.mockResolvedValue(user);
  ModerationRecord.findById.mockResolvedValue(record);

  await moderation.performAdminAction({
    recordId: record._id,
    adminId: ADMIN_ID,
    action: 'suspend',
    reason: 'Reviewed and confirmed.',
    durationDays: 3,
  });
  expect(user.status).toBe('suspended');
  expect(user.suspensionSource).toBe('admin');
  expect(user.suspendedUntil.getTime() - Date.now()).toBeGreaterThan(2 * 24 * 60 * 60 * 1000);
  expect(AdminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
    actorType: 'admin',
    action: 'content_moderation_admin_suspended',
  }));
  expect(notify).toHaveBeenCalledWith(USER_ID, expect.objectContaining({ type: 'account_suspended' }));

  await moderation.performAdminAction({
    recordId: record._id,
    adminId: ADMIN_ID,
    action: 'reactivate',
  });
  expect(user.status).toBe('active');
  expect(user.suspensionSource).toBeUndefined();
  expect(AdminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
    actorType: 'admin',
    action: 'content_moderation_admin_reactivated',
  }));
  expect(notify).toHaveBeenCalledWith(USER_ID, expect.objectContaining({ type: 'account_reinstated' }));
});

test('upholding an appeal keeps the strike and records the result', async () => {
  const record = makeRecord({
    appealRequestedAt: new Date(),
    appealDecision: 'pending',
  });
  const user = makeUser({
    moderationStrikes: [{ record: record._id, issuedAt: new Date(), category: 'profanity', severity: 'mild' }],
    moderationStrikeCount: 1,
  });
  User.findById.mockResolvedValue(user);
  ModerationRecord.findById.mockResolvedValue(record);

  await moderation.performAdminAction({ recordId: record._id, adminId: ADMIN_ID, action: 'uphold_appeal' });

  expect(record.appealDecision).toBe('upheld');
  expect(record.status).toBe('actioned');
  expect(user.moderationStrikes).toHaveLength(1);
  expect(notify).toHaveBeenCalledWith(USER_ID, expect.objectContaining({
    type: 'content_moderation_appeal_result',
    data: expect.objectContaining({ outcome: 'upheld' }),
  }));
  expect(AdminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
    action: 'content_moderation_appeal_upheld',
  }));
});

test('overturning an appeal removes the strike and notifies the user', async () => {
  const record = makeRecord({
    appealRequestedAt: new Date(),
    appealDecision: 'pending',
  });
  const user = makeUser({
    moderationStrikes: [{ record: record._id, issuedAt: new Date(), category: 'profanity', severity: 'mild' }],
    moderationStrikeCount: 1,
  });
  User.findById.mockResolvedValue(user);
  mockAtomicStrikeRemoval(user);
  ModerationRecord.findById.mockResolvedValue(record);

  await moderation.performAdminAction({ recordId: record._id, adminId: ADMIN_ID, action: 'overturn_appeal' });

  expect(record.appealDecision).toBe('overturned');
  expect(record.status).toBe('dismissed');
  expect(user.moderationStrikes).toHaveLength(0);
  expect(user.moderationStrikeCount).toBe(0);
  expect(notify).toHaveBeenCalledWith(USER_ID, expect.objectContaining({
    type: 'content_moderation_appeal_result',
    data: expect.objectContaining({ outcome: 'overturned', strikeCount: 0 }),
  }));
  expect(AdminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
    action: 'content_moderation_appeal_overturned',
  }));
});

test('requires explicit admin confirmation before permanent removal', async () => {
  const record = makeRecord();
  const user = makeUser();
  User.findById.mockResolvedValue(user);
  ModerationRecord.findById.mockResolvedValue(record);

  await expect(moderation.performAdminAction({
    recordId: record._id,
    adminId: ADMIN_ID,
    action: 'remove',
    reason: 'Confirmed severe abuse.',
  })).rejects.toMatchObject({ status: 400 });
  expect(user.status).toBe('active');

  await moderation.performAdminAction({
    recordId: record._id,
    adminId: ADMIN_ID,
    action: 'remove',
    reason: 'Confirmed severe abuse.',
    confirmPermanent: true,
  });
  expect(user.status).toBe('removed');
  expect(user.isActive).toBe(false);
});

test('resets strikes atomically, audits, and notifies the user', async () => {
  const user = makeUser({
    moderationStrikes: [{ record: '507f1f77bcf86cd799439012', issuedAt: new Date() }],
    moderationStrikeCount: 1,
  });
  User.findOneAndUpdate.mockResolvedValue(user);

  const result = await moderation.resetUserStrikes({
    userId: USER_ID,
    adminId: ADMIN_ID,
    reason: 'Reviewed account history.',
  });

  expect(result.removedCount).toBe(1);
  expect(User.findOneAndUpdate).toHaveBeenCalledWith(
    { _id: USER_ID, role: { $ne: 'admin' } },
    { $set: { moderationStrikes: [], moderationStrikeCount: 0 } },
    { returnDocument: 'before' },
  );
  expect(AdminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
    action: 'content_moderation_strikes_reset',
  }));
  expect(notify).toHaveBeenCalledWith(USER_ID, expect.objectContaining({
    type: 'content_moderation_strikes_reset',
  }));
});

test('creates one admin review appeal for each moderation record', async () => {
  const record = makeRecord({ appealRequestedAt: undefined, appealReason: undefined });
  ModerationRecord.findOne.mockResolvedValue(record);
  ModerationRecord.findOneAndUpdate.mockImplementation(async (filter, update) => {
    expect(filter.user).toBe(USER_ID);
    if (record.appealRequestedAt) return null;
    Object.assign(record, update.$set);
    return record;
  });

  const appealed = await moderation.submitAppeal({ recordId: record._id, userId: USER_ID, reason: 'This was a false positive.' });

  expect(appealed.status).toBe('pending_review');
  expect(appealed.appealRequestedAt).toBeInstanceOf(Date);
  expect(notifyAdmins).toHaveBeenCalledWith(expect.objectContaining({
    type: 'moderation_review_required',
    data: expect.objectContaining({ appeal: true }),
  }));
  await expect(moderation.submitAppeal({ recordId: record._id, userId: USER_ID })).rejects.toMatchObject({ status: 409 });

  ModerationRecord.findOne.mockResolvedValueOnce(null);
  await expect(moderation.submitAppeal({ recordId: record._id, userId: ADMIN_ID })).rejects.toMatchObject({ status: 404 });
  expect(ModerationRecord.findOne).toHaveBeenCalledWith({ _id: record._id, user: ADMIN_ID });
});

test('returns status data only for the authenticated record owner', async () => {
  const ownRecord = {
    _id: '507f1f77bcf86cd799439012',
    category: 'profanity',
    severity: 'mild',
    status: 'pending_review',
    strikeNumber: 1,
    appealRequestedAt: new Date(),
    appealDecision: 'pending',
    excerpt: 'private excerpt',
  };
  const ownQuery = {
    select: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(ownRecord),
  };
  const otherQuery = {
    select: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(null),
  };
  ModerationRecord.findOne.mockReturnValueOnce(ownQuery).mockReturnValueOnce(otherQuery);
  const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };

  await moderationController.getMyRecord({
    params: { recordId: ownRecord._id },
    user: { _id: USER_ID },
  }, response);
  expect(ModerationRecord.findOne).toHaveBeenNthCalledWith(1, { _id: ownRecord._id, user: USER_ID });
  const ownerResponse = response.json.mock.calls[0][0];
  expect(ownerResponse.record.appealStatus).toBe('pending');
  expect(ownerResponse.record).not.toHaveProperty('excerpt');

  response.json.mockClear();
  await moderationController.getMyRecord({
    params: { recordId: ownRecord._id },
    user: { _id: ADMIN_ID },
  }, response);
  expect(ModerationRecord.findOne).toHaveBeenNthCalledWith(2, { _id: ownRecord._id, user: ADMIN_ID });
  expect(response.status).toHaveBeenCalledWith(404);
  expect(response.json).toHaveBeenCalledWith({ message: 'Moderation record not found.' });
});

test('allows only one concurrent appeal for a record', async () => {
  const record = makeRecord();
  let appealClaimed = false;
  ModerationRecord.findOne.mockImplementation(async () => ({ ...record }));
  ModerationRecord.findOneAndUpdate.mockImplementation(async (filter, update) => {
    expect(filter.user).toBe(USER_ID);
    if (appealClaimed) return null;
    appealClaimed = true;
    return { ...record, ...update.$set };
  });

  const outcomes = await Promise.allSettled([
    moderation.submitAppeal({ recordId: record._id, userId: USER_ID }),
    moderation.submitAppeal({ recordId: record._id, userId: USER_ID }),
  ]);

  expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
  expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
  expect(outcomes.find((outcome) => outcome.status === 'rejected').reason.status).toBe(409);
  expect(AdminAuditLog.create).toHaveBeenCalledTimes(1);
});

test('stores only a short excerpt for a flagged text', async () => {
  const user = makeUser();
  User.findById.mockResolvedValue(user);
  mockAtomicStrikeUpdates(user);
  const longText = 'x'.repeat(1000);

  await moderation.moderateContent({
    userId: USER_ID,
    sourceType: 'chat_message',
    text: longText,
    classify: jest.fn().mockResolvedValue(mildVerdict),
  });

  const savedRecord = ModerationRecord.mock.results[0].value;
  expect(savedRecord.excerpt).toBe(longText.slice(0, 240));
  expect(savedRecord).not.toHaveProperty('text');
});

test('stores a bounded AI reason without repeating words from the flagged text', async () => {
  const user = makeUser();
  User.findById.mockResolvedValue(user);
  mockAtomicStrikeUpdates(user);
  const text = 'That badword should not appear in the explanation.';

  await moderation.moderateContent({
    userId: USER_ID,
    sourceType: 'chat_message',
    text,
    classify: jest.fn().mockResolvedValue({
      category: 'profanity',
      severity: 'mild',
      reason: 'The term "badword" is used to insult another person.',
    }),
  });

  const savedRecord = ModerationRecord.mock.results[0].value;
  expect(savedRecord.aiReason).toBeDefined();
  expect(savedRecord.aiReason.length).toBeLessThanOrEqual(200);
  expect(savedRecord.aiReason).not.toContain('badword');
});

test('filters and paginates queue records without returning user emails', async () => {
  const record = {
    _id: '507f1f77bcf86cd799439012',
    status: 'pending_review',
    severity: 'severe',
    category: 'hate',
    sourceType: 'chat_message',
    appealDecision: 'pending',
    createdAt: new Date('2026-01-10T12:00:00.000Z'),
    excerpt: 'Short safe excerpt',
    user: { _id: USER_ID, name: 'Test User', role: 'client', email: 'user@example.com', moderationStrikes: [] },
  };
  const query = {
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    populate: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue([record]),
  };
  ModerationRecord.find.mockReturnValue(query);
  ModerationRecord.countDocuments.mockResolvedValue(1);
  User.find.mockReturnValue({
    select: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue([{ _id: USER_ID }]),
    }),
  });
  const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  const from = new Date('2026-01-01T00:00:00.000Z');
  const to = new Date('2026-01-31T23:59:59.999Z');

  await moderationController.listQueue({
    query: {
      status: 'all',
      severity: 'severe',
      category: 'hate',
      contentType: 'chat_message',
      appealStatus: 'pending',
      search: 'user@example.com',
      from: '2026-01-01',
      to: '2026-01-31',
      page: '2',
      limit: '15',
    },
  }, response);

  const [filter] = ModerationRecord.find.mock.calls[0];
  expect(filter).toMatchObject({
    severity: 'severe',
    category: 'hate',
    sourceType: { $in: ['chat_message'] },
    user: { $in: [USER_ID] },
    createdAt: { $gte: from, $lte: to },
  });
  expect(filter.$and[0].$or[0]).toEqual({ appealDecision: 'pending' });
  expect(query.sort).toHaveBeenCalledWith({ createdAt: -1 });
  expect(query.skip).toHaveBeenCalledWith(15);
  const result = response.json.mock.calls[0][0];
  expect(result.records[0].appealStatus).toBe('pending');
  expect(result.records[0].user.email).toBeUndefined();
  expect(result.pagination).toMatchObject({ page: 2, limit: 15, total: 1 });
});

test('returns summary counts for open items, appeals, recent strikes and suspensions', async () => {
  ModerationRecord.countDocuments
    .mockResolvedValueOnce(4)
    .mockResolvedValueOnce(2)
    .mockResolvedValueOnce(3);
  User.countDocuments.mockResolvedValue(1);
  const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };

  await moderationController.summary({}, response);

  expect(response.json).toHaveBeenCalledWith({
    openItems: 4,
    appealsPending: 2,
    strikesLastSevenDays: 3,
    activeSuspensions: 1,
  });
});

test('prevents non-admins from accessing the moderation queue', async () => {
  const client = makeUser({ role: 'client' });
  User.findById.mockReturnValue({ select: jest.fn().mockResolvedValue(client) });
  const app = express();
  app.use(express.json(), require('../src/routes/contentModerationRoutes'));
  const token = jwt.sign({ userId: USER_ID, role: 'client' }, process.env.JWT_SECRET);

  const adminOnlyRequests = [
    () => request(app).get('/admin/summary'),
    () => request(app).get('/admin/queue'),
    () => request(app).get('/admin/507f1f77bcf86cd799439012'),
    () => request(app).post('/admin/507f1f77bcf86cd799439012/action').send({ action: 'warn' }),
    () => request(app).post(`/admin/users/${USER_ID}/reset-strikes`).send({ reason: 'Reviewed history.' }),
  ];
  for (const createRequest of adminOnlyRequests) {
    await createRequest().set('Authorization', `Bearer ${token}`).expect(403);
  }
  expect(ModerationRecord.countDocuments).not.toHaveBeenCalled();
  expect(ModerationRecord.find).not.toHaveBeenCalled();
});
