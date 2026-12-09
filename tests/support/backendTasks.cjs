/**
 * Runs YOUR real backend code in Node (no MongoDB, no email). The database is replaced by small stand-ins.
 * Folder layout assumed:  Safire/safire-backend  and  Safire/safire-frontend/cypress/support/(this file)
 */
const path = require('path');

const BACKEND = path.resolve(__dirname, '../../../safire-backend');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'cypress-test-secret';

const load = (rel) => require(path.join(BACKEND, rel));
const dep = (name) => require(require.resolve(name, { paths: [BACKEND] })); // use the backend's own node_modules

const fakeRes = () => {
  const r = { statusCode: 200, body: null };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};

// ---- Business Rule 3: freelancer trust score (utils/trustScore.js) ----
function trustScore(profile) {
  return load('src/utils/trustScore').calculateFreelancerTrust(profile);
}

// ---- Session guard (middleware/authMiddleware.js: protect) ----
async function sessionGuard({ purpose, place = 'header', url = '/api/profile/skills', userStatus = 'active' }) {
  const jwt = dep('jsonwebtoken');
  const User = load('src/models/User');
  const { protect } = load('src/middleware/authMiddleware');

  const user = { _id: 'u1', role: 'freelancer', status: userStatus, isSuspended: false };
  User.findById = () => ({ select: () => Promise.resolve(user) });     // stand-in for MongoDB

  const payload = purpose ? { userId: 'u1', purpose } : { userId: 'u1' };
  const token = jwt.sign(payload, process.env.JWT_SECRET);
  const req = { headers: {}, query: {}, originalUrl: url };
  if (place === 'header') req.headers.authorization = `Bearer ${token}`;
  else req.query.token = token;

  const res = fakeRes();
  let nextCalled = false;
  await protect(req, res, () => { nextCalled = true; });
  return { status: res.statusCode, body: res.body, nextCalled };
}

// ---- Role guard (restrictTo) ----
function roleGuard({ role, allowed }) {
  const { restrictTo } = load('src/middleware/authMiddleware');
  const res = fakeRes();
  let nextCalled = false;
  restrictTo(allowed)({ user: { role } }, res, () => { nextCalled = true; });
  return { status: res.statusCode, body: res.body, nextCalled };
}

// ---- Requirement IDs (utils/requirementId.js) ----
function formatId(n) {
  return load('src/utils/requirementId').formatRequirementId(n);
}
async function nextNumber({ existingIds }) {
  const ExtractedRequirement = load('src/models/ExtractedRequirement');
  ExtractedRequirement.find = () => ({
    select: () => ({ lean: async () => existingIds.map((requirementId) => ({ requirementId })) }),
  });
  const { nextRequirementNumber, formatRequirementId } = load('src/utils/requirementId');
  const n = await nextRequirementNumber('project1');
  return { n, id: formatRequirementId(n) };
}

// ---- Private upload path (services/storageService.js: safePath, must be exported) ----
function safePath(key) {
  const storage = load('src/services/storageService');
  if (typeof storage.safePath !== 'function') return { error: 'safePath is not exported. Add it to module.exports.' };
  try { return { path: storage.safePath(key), root: storage.root }; }
  catch (e) { return { error: e.message, root: storage.root }; }
}

// ---- Change history is read-only (models/ChangeHistory.js) ----
async function changeHistory(op) {
  const CH = load('src/models/ChangeHistory');
  const id = () => new CH.base.Types.ObjectId();
  const make = () => new CH({
    project: id(), requirement: id(), changeRequest: id(), beforeText: 'old', afterText: 'new',
  });
  const run = async (fn) => { try { await fn(); return { error: null }; } catch (e) { return { error: e.message }; } };

  if (op === 'create') {
    const doc = make();
    const invalid = doc.validateSync();
    return { valid: !invalid, hasCreatedAt: !!CH.schema.path('createdAt'), hasUpdatedAt: !!CH.schema.path('updatedAt') };
  }
  if (op === 'modify') {
    const doc = make();
    doc.isNew = false;            // pretend it was already saved
    doc.afterText = 'changed';
    return run(() => doc.save());
  }
  if (op === 'updateMany') return run(() => CH.updateMany({}, { $set: { afterText: 'x' } }));
  if (op === 'deleteMany') return run(() => CH.deleteMany({}));
  return { error: 'unknown op' };
}

module.exports = { trustScore, sessionGuard, roleGuard, formatId, nextNumber, safePath, changeHistory };
