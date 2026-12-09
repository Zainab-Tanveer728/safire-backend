const {
  validateJobDescription, validatePublishedBudget, validatePublishedJobDates,
} = require('../../src/utils/jobPostValidation');

describe('published job content validation', () => {
  it('accepts a meaningful description regardless of how skills are tagged', () => {
    expect(validateJobDescription('Build a React dashboard that helps teams manage project invoices.')).toBeNull();
  });

  it('rejects a description made of a single random token', () => {
    expect(validateJobDescription('sjfdwhrouwoflkamldjoijrelkrjoadnkroqf')).toMatch(/clear job description/i);
  });
});

describe('published job budget validation', () => {
  it('requires at least one budget value but accepts either bound', () => {
    expect(validatePublishedBudget(undefined, undefined)).toMatch(/budget/i);
    expect(validatePublishedBudget(500, undefined)).toBeNull();
    expect(validatePublishedBudget(undefined, 1000)).toBeNull();
  });
});

describe('published job date validation', () => {
  const now = new Date('2026-12-09T12:00:00.000Z');

  it('requires an end date', () => {
    expect(validatePublishedJobDates(undefined, undefined, now)).toMatch(/end date/i);
  });

  it('rejects deadlines before today and before the start date', () => {
    expect(validatePublishedJobDates(undefined, new Date('2026-12-08T00:00:00.000Z'), now))
      .toMatch(/cannot be in the past/i);
    expect(validatePublishedJobDates(
      new Date('2026-12-12T00:00:00.000Z'),
      new Date('2026-12-11T00:00:00.000Z'),
      now
    )).toMatch(/after the start date/i);
  });
});
