/**
 * Backend major features - real backend code, fake database (Jest).
 *  Freelancer trust score (BR3)   ATC-01..03
 *  Session guard                  ATC-04..07
 *  Requirement ID / storage path  ATC-16..18
 *  Change history is read-only    ATC-19..21
 */
const {
  trustScore, sessionGuard, roleGuard, formatId, nextNumber, safePath, changeHistory,
} = require('../support/backendTasks.cjs');

const five = ['a', 'b', 'c', 'd', 'e'].map((name) => ({ name }));
const confirmed = () => ({ status: 'confirmed' });
const verified = { isVerified: true };
const profile = { ...verified, onboarding: { basicProfileDone: true } };
const github = { ...profile, githubAccessToken: 'gh_token' };

describe('Freelancer trust score (Business Rule 3)', () => {
  it('ATC-01 each signal adds its points: 20 / 35 / 60 / 100', async () => {
    const full = { ...github, resumeText: 'cv text', skills: five, employerVerifications: [confirmed()] };
    const cases = [[verified, 20], [profile, 35], [github, 60], [full, 100]];
    for (const [p, expected] of cases) {
      expect(await trustScore(p)).toBe(expected);
    }
  });

  it('ATC-02 complete profile without employer = 90', async () => {
    expect(await trustScore({ ...github, resumeText: 'cv text', skills: five })).toBe(90);
  });

  it('ATC-03 never above 100 (only 2 employers count)', async () => {
    const p = {
      ...github, resumeText: 'cv text', skills: five,
      employerVerifications: [confirmed(), confirmed(), confirmed()],
    };
    expect(await trustScore(p)).toBe(100);
  });
});

describe('Session guard', () => {
  it('ATC-04 reset-password token cannot be used as a login token', async () => {
    const r = await sessionGuard({ purpose: 'reset' });
    expect(r.status).toBe(401);
    expect(r.body.message).toBe('Invalid token.');
    expect(r.nextCalled).toBe(false);
  });

  it('ATC-05 token in the URL is refused (allowed only on /github/connect)', async () => {
    const refused = await sessionGuard({ place: 'query' });
    expect(refused.status).toBe(401);
    expect(refused.body.message).toBe('No token provided. Please log in.');
    const allowed = await sessionGuard({ place: 'query', url: '/api/profile/github/connect?token=x' });
    expect(allowed.nextCalled).toBe(true);
  });

  it('ATC-06 suspended user is refused', async () => {
    const r = await sessionGuard({ userStatus: 'suspended' });
    expect(r.status).toBe(403);
    expect(r.body.message).toBe('Account suspended.');
  });

  it('ATC-07 role restriction is enforced', async () => {
    const refused = await roleGuard({ role: 'freelancer', allowed: 'admin' });
    expect(refused.status).toBe(403);
    expect(refused.body.message).toBe('You do not have permission to do this.');
    const allowed = await roleGuard({ role: 'admin', allowed: 'admin' });
    expect(allowed.nextCalled).toBe(true);
  });

  it('a valid token of an active user is accepted', async () => {
    expect((await sessionGuard({})).nextCalled).toBe(true);
  });
});

describe('Requirement IDs and storage path', () => {
  it('ATC-16 requirement number is formatted as an RQ id', async () => {
    expect(await formatId(42)).toBe('RQ-042');
  });

  it('ATC-17 next requirement number of a project', async () => {
    const next = await nextNumber({ existingIds: ['RQ-001', 'RQ-007'] });
    expect(next.n).toBe(8);
    expect(next.id).toBe('RQ-008');
    const first = await nextNumber({ existingIds: [] });
    expect(first.n).toBe(1);
    expect(first.id).toBe('RQ-001');
  });

  it('ATC-18 a storage key stays inside the private upload folder', async () => {
    const inside = await safePath('meetings/abc/client_1700000000000.webm');
    expect(inside.error).toBeUndefined();
    expect(inside.path.startsWith(inside.root)).toBe(true);
    const outside = await safePath('../../secret.txt');
    expect(outside.error).toBe('Invalid storage key.');
  });
});

describe('Change history is read-only', () => {
  it('ATC-19 an entry can be created (valid, createdAt only, no updatedAt)', async () => {
    const r = await changeHistory('create');
    expect(r.valid).toBe(true);
    expect(r.hasCreatedAt).toBe(true);
    expect(r.hasUpdatedAt).toBe(false);
  });

  it('ATC-20 a saved entry cannot be changed', async () => {
    expect((await changeHistory('modify')).error).toBe('Change history is read-only.');
  });

  it('ATC-21 bulk update and bulk delete are refused', async () => {
    expect((await changeHistory('updateMany')).error).toBe('Change history is read-only.');
    expect((await changeHistory('deleteMany')).error).toBe('Change history is read-only.');
  });
});