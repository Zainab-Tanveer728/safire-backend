const { NOTIFICATION_CATALOG } = require('../../src/utils/notificationCatalog');

describe('admin review notification destinations', () => {
  const build = (data) => NOTIFICATION_CATALOG.admin_review_needed.build(data, {});

  it('opens the specific held job review page', () => {
    expect(build({ kind: 'job_post', jobId: 'job-123' }).link)
      .toBe('/admin/moderation/jobs/job-123');
  });

  it('opens the specific profile review page', () => {
    expect(build({ kind: 'profile', userId: 'user-123' }).link)
      .toBe('/admin/fake-profiles/user-123');
  });

  it('opens the specific user page for behavior alerts', () => {
    expect(build({ kind: 'behavior', userId: 'user-456' }).link)
      .toBe('/admin/users/user-456');
  });

  it('falls back to the relevant queue when an ID is unavailable', () => {
    expect(build({ kind: 'job_post' }).link).toBe('/admin/moderation');
    expect(build({ kind: 'profile' }).link).toBe('/admin/fake-profiles');
  });
});
