/**
 * Login rules (ATC-08..13, ATC-26..31) and employer verification (ATC-14, 15, ATC-32..34) (Jest).
 * Real handler code from authRoutes.js and profileController.js, fake database, fake email.
 * Numbers match Table 5.43 (Automated Test Cases) in the report.
 */
const { loginSteps, employerVerification } = require('../support/authTasks.cjs');

const good = { email: 'Ali@Example.com ', password: 'Correct#123' };
const bad = { email: 'ali@example.com', password: 'wrong' };
const wrongTimes = (n) => Array.from({ length: n }, () => bad);
const emp = (email, company = 'Acme') => ({ companyName: company, employerEmail: email, jobTitle: 'Dev' });
const hoursAgo = (h) => new Date(Date.now() - h * 3600000).toISOString();

describe('Login and account lock', () => {
  it('ATC-26 both fields are required', async () => {
    const r = await loginSteps({ user: null, steps: [{ email: 'a@b.com' }] });
    expect(r.results[0].status).toBe(400);
    expect(r.results[0].message).toBe('Email and password are required.');
  });

  it('ATC-27 an unknown email is told to register first (404)', async () => {
    const r = await loginSteps({ user: null, steps: [bad] });
    expect(r.results[0].status).toBe(404);
    expect(r.results[0].message).toBe('No account found with this email. Please register first.');
  });

  it('ATC-28 a Google-only account is told to use Google sign-in', async () => {
    const r = await loginSteps({ user: { password: null }, steps: [good] });
    expect(r.results[0].status).toBe(401);
    expect(r.results[0].message).toContain('Google');
  });

  it('ATC-29 a wrong password is refused and the attempt is counted', async () => {
    const r = await loginSteps({ user: { password: 'Correct#123' }, steps: wrongTimes(2) });
    expect(r.results.map((x) => x.status)).toEqual([401, 401]);
    expect(r.loginAttempts).toBe(2);
    expect(r.lockMinutes).toBeNull();
  });

  it('ATC-09 after 5 wrong attempts the account is locked (423), even for the right password', async () => {
    const r = await loginSteps({ user: { password: 'Correct#123' }, steps: [...wrongTimes(5), good] });
    expect(r.results[4].status).toBe(401); // 5th wrong attempt
    expect(r.results[5].status).toBe(423); // right password while locked
    expect(r.results[5].message).toContain('Account locked');
  });

  it('ATC-30 the lock lasts about 15 minutes', async () => {
    const r = await loginSteps({ user: { password: 'Correct#123' }, steps: wrongTimes(5) });
    expect(r.lockMinutes).toBeGreaterThanOrEqual(14);
    expect(r.lockMinutes).toBeLessThanOrEqual(15.1);
  });

  it('ATC-10 once the lock has ended, the right password works and clears the counter', async () => {
    const r = await loginSteps({
      user: { password: 'Correct#123', loginAttempts: 5, lockOffsetMs: -60000 }, steps: [good],
    });
    expect(r.results[0].status).toBe(200);
    expect(r.loginAttempts).toBe(0);
    expect(r.lockMinutes).toBeNull();
  });

  it('ATC-31 an expired lock starts counting again from 1', async () => {
    const r = await loginSteps({
      user: { password: 'Correct#123', loginAttempts: 5, lockOffsetMs: -60000 }, steps: [bad],
    });
    expect(r.results[0].status).toBe(401);
    expect(r.loginAttempts).toBe(1);
    expect(r.lockMinutes).toBeNull();
  });

  it('ATC-11 an unverified email cannot log in', async () => {
    const r = await loginSteps({ user: { password: 'Correct#123', isVerified: false }, steps: [good] });
    expect(r.results[0].status).toBe(403);
    expect(r.results[0].message).toBe('Please verify your email first.');
    expect(r.results[0].body.userId).toBe('u1');
  });

  it('ATC-12, ATC-13 suspended and removed accounts cannot log in', async () => {
    const suspended = await loginSteps({ user: { password: 'Correct#123', status: 'suspended' }, steps: [good] });
    expect(suspended.results[0].status).toBe(403);
    expect(suspended.results[0].message).toBe('Account suspended. Contact support.');
    const removed = await loginSteps({ user: { password: 'Correct#123', status: 'removed' }, steps: [good] });
    expect(removed.results[0].status).toBe(403);
    expect(removed.results[0].message).toBe('Account no longer exists.');
  });

  it('ATC-08 a good login returns a 7-day token with the role and clears earlier failures', async () => {
    const r = await loginSteps({ user: { password: 'Correct#123', loginAttempts: 3 }, steps: [good] });
    const out = r.results[0];
    expect(out.status).toBe(200);
    expect(out.body.role).toBe('freelancer');
    expect(out.jwt.userId).toBe('u1');
    expect(out.jwt.role).toBe('freelancer');
    expect(out.jwt.exp - out.jwt.iat).toBe(7 * 24 * 60 * 60);
    expect(r.loginAttempts).toBe(0);
  });
});

describe('Employer verification request', () => {
  it('ATC-32 bad input is refused: empty list, more than 5, own email, invalid email', async () => {
    const empty = await employerVerification({ employers: [] });
    expect(empty.status).toBe(400);
    expect(empty.body.message).toBe('No employers provided.');
    const six = Array.from({ length: 6 }, (_, i) => emp(`hr${i}@acme.com`, `Co${i}`));
    expect((await employerVerification({ employers: six })).status).toBe(400);
    const own = await employerVerification({ employers: [emp('ME@example.com')] });
    expect(own.status).toBe(400);
    expect(own.body.message).toContain('cannot verify yourself');
    const invalid = await employerVerification({ employers: [emp('not-an-email')] });
    expect(invalid.status).toBe(400);
    expect(invalid.body.message).toContain('not a valid email');
  });

  it('ATC-33 an employer who is still pending is not asked twice (409), an expired request can be sent again', async () => {
    const pending = [{ status: 'pending', employerEmail: 'hr@acme.com', requestedAt: hoursAgo(1) }];
    const again = await employerVerification({ employers: [emp('hr@acme.com')], pending });
    expect(again.status).toBe(409);
    expect(again.pushedCount).toBe(0);
    const old = [{ status: 'pending', employerEmail: 'hr@acme.com', requestedAt: hoursAgo(73) }];
    const expired = await employerVerification({ employers: [emp('hr@acme.com')], pending: old });
    expect(expired.hours).toBe(72);
    expect(expired.status).toBe(200);
    expect(expired.pushedCount).toBe(1);
  });

  it('ATC-14 a valid request stores a 64-character token and sends the email', async () => {
    const r = await employerVerification({ employers: [emp('hr@acme.com')] });
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
    expect(r.body.sent).toBe(1);
    expect(r.tokenLengths).toEqual([64]);
    expect(r.emails).toEqual(['hr@acme.com']);
  });

  it('ATC-15 if no email can be sent: 502, and the saved records are removed so the user can retry', async () => {
    const r = await employerVerification({ employers: [emp('hr@acme.com')], failAll: true });
    expect(r.status).toBe(502);
    expect(r.pushedCount).toBe(1);
    expect(r.pulledCount).toBe(1);
  });

  it('ATC-34 if only some emails fail, the rest succeed and the failed company is listed', async () => {
    const r = await employerVerification({
      employers: [emp('a@acme.com', 'Acme'), emp('b@beta.com', 'Beta')], failFor: ['b@beta.com'],
    });
    expect(r.status).toBe(200);
    expect(r.body.sent).toBe(1);
    expect(r.body.failed).toEqual(['Beta']);
    expect(r.pulledCount).toBe(1);
  });
});