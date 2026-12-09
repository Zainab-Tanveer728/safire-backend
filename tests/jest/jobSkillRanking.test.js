jest.mock('../../src/models/Job', () => ({ find: jest.fn() }));
jest.mock('../../src/models/JobApplication', () => ({ aggregate: jest.fn(), find: jest.fn() }));
jest.mock('../../src/models/Project', () => ({}));
jest.mock('../../src/models/User', () => ({ findById: jest.fn() }));
jest.mock('../../src/models/notification', () => ({}));
jest.mock('../../src/services/notificationService', () => ({ notify: jest.fn(), notifyAdmins: jest.fn() }));
jest.mock('../../src/services/behaviorActivityService', () => ({ recordBehaviorActivity: jest.fn() }));
jest.mock('../../src/services/aiScamService', () => ({ scanJobPost: jest.fn() }));
jest.mock('../../src/controllers/reviewController', () => ({ ratingSummaries: jest.fn() }));
jest.mock('../../src/utils/publicResumeWork', () => ({ extractPublicResumeWork: jest.fn() }));
jest.mock('../../src/middleware/authMiddleware', () => ({
  protect: (req, res, next) => {
    req.user = { _id: '200000000000000000000002', role: 'freelancer' };
    next();
  },
}));
jest.mock('../../src/middleware/platformFeature', () => ({
  requirePlatformFeature: () => (req, res, next) => next(),
}));

const express = require('express');
const request = require('supertest');
const Job = require('../../src/models/Job');
const JobApplication = require('../../src/models/JobApplication');
const User = require('../../src/models/User');
const { matchJobSkills } = require('../../src/utils/skillMatching');
const jobRoutes = require('../../src/routes/jobRoutes');

const app = express();
app.use(express.json());
app.use('/api/jobs', jobRoutes);

let fixtureJobs;
let profileSkills;

function datedJob(id, skills, createdAt, overrides = {}) {
  return {
    _id: id,
    title: id,
    skills,
    status: 'open',
    moderationStatus: 'visible',
    createdAt: new Date(createdAt),
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  fixtureJobs = [];
  profileSkills = [];
  Job.find.mockImplementation((filter) => ({
    sort: jest.fn().mockReturnThis(),
    populate: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(fixtureJobs.filter((job) =>
      job.status === filter.status
      && (filter.moderationStatus?.$ne !== 'hidden' || job.moderationStatus !== 'hidden'))),
  }));
  User.findById.mockReturnValue({
    select: jest.fn().mockReturnThis(),
    lean: jest.fn().mockImplementation(() => Promise.resolve({ skills: profileSkills })),
  });
  JobApplication.aggregate.mockResolvedValue([]);
  JobApplication.find.mockReturnValue({
    select: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue([]),
  });
});

describe('job skill matching', () => {
  it('normalizes case, punctuation, aliases, and object- or string-style skills', () => {
    const result = matchJobSkills(
      [{ name: 'React.js' }, 'NodeJS', { name: 'JavaScript' }],
      [' reactJS ', { name: 'Node.js' }, { name: 'JS' }],
    );

    expect(result).toMatchObject({
      skillMatchCount: 3,
      matchedSkills: ['React.js', 'NodeJS', 'JavaScript'],
      coverage: 1,
    });
    expect(matchJobSkills('React.js, NodeJS', { name: 'ReactJS' })).toMatchObject({
      skillMatchCount: 1,
      matchedSkills: ['React.js'],
    });
  });

  it('ranks by match count, then coverage, then newest while retaining non-matches', async () => {
    profileSkills = [{ name: 'ReactJS' }, { name: 'Node.js' }, 'JS'];
    fixtureJobs = [
      datedJob('no-match', ['Go'], '2025-03-04'),
      datedJob('partial', ['React', 'PostgreSQL'], '2025-03-03'),
      datedJob('full-single', ['NODE'], '2025-03-02'),
      datedJob('newer-single', ['React'], '2025-03-05'),
      datedJob('all-matches', ['React.js', 'NodeJS', 'JavaScript'], '2025-03-01'),
    ];

    const response = await request(app).get('/api/jobs');

    expect(response.status).toBe(200);
    expect(response.body.jobs.map((job) => job._id)).toEqual([
      'all-matches', 'newer-single', 'full-single', 'partial', 'no-match',
    ]);
    expect(response.body.jobs[0]).toMatchObject({
      skillMatchCount: 3,
      matchedSkills: ['React.js', 'NodeJS', 'JavaScript'],
    });
    expect(response.body.jobs[4]).toMatchObject({ skillMatchCount: 0, matchedSkills: [] });
  });

  it('keeps the existing newest-first order when the freelancer has no usable skills', async () => {
    profileSkills = [{ name: '' }, null];
    fixtureJobs = [
      datedJob('newer-no-match', ['Go'], '2025-03-02'),
      datedJob('older-match', ['React'], '2025-03-01'),
    ];

    const response = await request(app).get('/api/jobs');

    expect(response.body.jobs.map((job) => job._id)).toEqual(['newer-no-match', 'older-match']);
    expect(response.body.jobs.map((job) => job.skillMatchCount)).toEqual([0, 0]);
  });

  it('ranks the full filtered result before selecting a page', async () => {
    profileSkills = ['React'];
    fixtureJobs = [
      datedJob('newest', ['Go'], '2025-03-04'),
      datedJob('best', ['React'], '2025-03-01'),
      datedJob('middle', ['Node'], '2025-03-03'),
    ];

    const pageOne = await request(app).get('/api/jobs?q=React&skill=React&page=1&limit=1');
    const pageTwo = await request(app).get('/api/jobs?page=2&limit=1');

    expect(pageOne.body.jobs.map((job) => job._id)).toEqual(['best']);
    expect(pageOne.body.pagination).toEqual({
      page: 1, limit: 1, total: 3, pages: 3, hasProfileSkills: true,
    });
    expect(Job.find.mock.calls[0][0].$or[0].title).toEqual(/React/i);
    expect(Job.find.mock.calls[0][0].skills).toEqual(/^React$/i);
    expect(pageTwo.body.jobs.map((job) => job._id)).toEqual(['newest']);
  });

  it('keeps hidden and non-open jobs excluded from the freelancer listing', async () => {
    profileSkills = ['React'];
    fixtureJobs = [
      datedJob('visible', ['React'], '2025-03-01'),
      datedJob('hidden', ['React'], '2025-03-02', { moderationStatus: 'hidden' }),
      datedJob('under-review', ['React'], '2025-03-03', { status: 'under_review' }),
      datedJob('removed', ['React'], '2025-03-04', { status: 'removed' }),
      datedJob('expired', ['React'], '2025-03-05', { deadline: '2020-01-01' }),
    ];

    const response = await request(app).get('/api/jobs');

    expect(response.body.jobs.map((job) => job._id)).toEqual(['visible']);
    expect(Job.find).toHaveBeenCalledWith({
      status: 'open',
      moderationStatus: { $ne: 'hidden' },
    });
  });
});
