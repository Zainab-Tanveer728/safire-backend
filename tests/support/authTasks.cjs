/**
 * Batch 2 tasks: login lock rules, employer verification, "is the feature in the code?" checks.
 * The REAL handler code is cut out of your files and run in Node with a fake database and fake email.
 *   login            -> safire-backend/src/routes/authRoutes.js         (const loginHandler = (adminOnly = false) => ...)
 *   employer         -> safire-backend/src/controllers/profileController.js (requestEmployerVerification)
 */
const fs = require('fs');
const path = require('path');

const BACKEND = path.resolve(__dirname, '../../../safire-backend');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'jest-test-secret';
const dep = (name) => require(require.resolve(name, { paths: [BACKEND] }));
const read = (rel) => fs.readFileSync(path.join(BACKEND, rel), 'utf8');

function cut(rel, re, label) {
  const m = read(rel).match(re);
  if (!m) throw new Error(`${label} was not found in ${rel}`);
  return m[0];
}
const fakeRes = () => {
  const r = { statusCode: 200, body: null };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};
const quiet = { log() {}, error() {}, warn() {} };
// A fake database query: can be awaited directly, or chained with .select() / .lean() / .populate().
const query = (value) => {
  const q = {
    select: () => q, lean: () => q, populate: () => q,
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
  };
  return q;
};

// ---------------------------------------------------------------- login
function buildLoginHandler(store) {
  const bcrypt = dep('bcryptjs');
  const jwt = dep('jsonwebtoken');
  // the real handler: const loginHandler = (adminOnly = false) => async (req, res) => { ... };
  const block = cut('src/routes/authRoutes.js', /^const loginHandler = \(adminOnly = false\) => async[\s\S]*?\n\};/m, 'login handler');
  const FakeUser = {
    findOne: () => query(store.user),
    updateOne: async (_filter, upd) => { if (store.user && upd.$set) Object.assign(store.user, upd.$set); },
  };
  // same as router.post('/login', loginHandler()): the normal (not admin-only) login
  const code = `${block}\n return loginHandler();`;
  return new Function('User', 'bcrypt', 'jwt', 'buildUserPayload', 'console', code)(
    FakeUser, bcrypt, jwt, (u) => ({ id: u._id, role: u.role }), quiet
  );
}

// steps: [{ email, password }, ...] are sent one after another to the same user.
// user.lockOffsetMs: +ve = lock ends in the future, -ve = lock already ended.
async function loginSteps({ user, steps }) {
  const bcrypt = dep('bcryptjs');
  const jwt = dep('jsonwebtoken');
  let stored = null;
  if (user) {
    stored = { _id: 'u1', role: 'freelancer', isVerified: true, status: 'active', loginAttempts: 0, lockUntil: null, ...user };
    if (typeof user.password === 'string') stored.password = bcrypt.hashSync(user.password, 4);
    if (user.password === null) delete stored.password;
    if (typeof user.lockOffsetMs === 'number') stored.lockUntil = new Date(Date.now() + user.lockOffsetMs);
    delete stored.lockOffsetMs;
  }
  const store = { user: stored };
  const handler = buildLoginHandler(store);
  const results = [];
  for (const body of steps) {
    const res = fakeRes();
    await handler({ body }, res);
    const out = { status: res.statusCode, message: res.body && res.body.message, body: res.body };
    if (res.body && res.body.token) out.jwt = jwt.verify(res.body.token, process.env.JWT_SECRET);
    results.push(out);
  }
  const lockMin = store.user && store.user.lockUntil ? (new Date(store.user.lockUntil).getTime() - Date.now()) / 60000 : null;
  return { results, loginAttempts: store.user ? store.user.loginAttempts : null, lockMinutes: lockMin };
}

// ---------------------------------------------------------------- employer verification
async function employerVerification({ employers, myEmail = 'me@example.com', pending = [], failAll = false, failFor = [] }) {
  const crypto = require('crypto');
  const block = cut('src/controllers/profileController.js', /^exports\.requestEmployerVerification = async[\s\S]*?\n\};/m, 'requestEmployerVerification');
  const hours = Number(cut('src/controllers/profileController.js', /^const VERIFY_HOURS\s*=\s*\d+/m, 'VERIFY_HOURS').match(/\d+$/)[0]);
  const emailRe = eval(cut('src/controllers/profileController.js', /^const EMAIL_RE\s*=\s*(\/.*\/)/m, 'EMAIL_RE').match(/(\/.*\/)$/)[1]);

  const calls = { pushed: [], pulled: [], emails: [] };
  const user = { _id: 'u1', name: 'Test Freelancer', email: myEmail, employerVerifications: pending };
  const FakeUser = {
    findById: async () => user,
    updateOne: async (_f, upd) => {
      if (upd.$push) calls.pushed.push(...upd.$push.employerVerifications.$each);
      if (upd.$pull) calls.pulled.push(...upd.$pull.employerVerifications.verificationToken.$in);
    },
  };
  const send = async (args) => {
    calls.emails.push(args.to);
    return !(failAll || failFor.includes(args.to));
  };
  const code = `const exports = {}; ${block}\n return exports.requestEmployerVerification;`;
  const handler = new Function('User', 'crypto', 'sendEmployerVerificationEmail', 'VERIFY_MS', 'VERIFY_HOURS', 'EMAIL_RE', 'console', code)(
    FakeUser, crypto, send, hours * 3600000, hours, emailRe, quiet
  );
  const res = fakeRes();
  await handler({ body: { employers }, user: { _id: 'u1' } }, res);
  return {
    status: res.statusCode, body: res.body, hours,
    pushedCount: calls.pushed.length, pulledCount: calls.pulled.length,
    tokenLengths: calls.pushed.map((r) => r.verificationToken.length), emails: calls.emails,
  };
}

// ---------------------------------------------------------------- "is this feature in the code?"
function walk(dir, out = []) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    if (f.name === 'node_modules') continue;
    const p = path.join(dir, f.name);
    if (f.isDirectory()) walk(p, out); else if (f.name.endsWith('.js')) out.push(p);
  }
  return out;
}
function codeSearch({ pattern, near }) {
  const files = walk(path.join(BACKEND, 'src'));
  const re = new RegExp(pattern, 'i');
  const hits = [];
  for (const f of files) {
    // ignore commented-out lines so old comments do not count as a feature
    const text = fs.readFileSync(f, 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
    if (!near) { if (re.test(text)) hits.push(path.relative(BACKEND, f)); continue; }
    const nearRe = new RegExp(near, 'i');
    let m; const g = new RegExp(pattern, 'ig');
    while ((m = g.exec(text))) {
      if (nearRe.test(text.slice(Math.max(0, m.index - 800), m.index + 800))) { hits.push(path.relative(BACKEND, f)); break; }
    }
  }
  return { files: files.length, hits };
}

module.exports = { loginSteps, employerVerification, codeSearch };