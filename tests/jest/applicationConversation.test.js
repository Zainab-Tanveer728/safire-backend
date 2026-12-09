jest.mock('../../src/models/Job', () => ({
  find: jest.fn(),
  findById: jest.fn(),
  findOneAndUpdate: jest.fn(),
  updateOne: jest.fn(),
}));
jest.mock('../../src/models/JobApplication', () => ({
  find: jest.fn(),
  findById: jest.fn(),
  findOne: jest.fn(),
  find: jest.fn(),
  findOneAndUpdate: jest.fn(),
  updateOne: jest.fn(),
  updateMany: jest.fn(),
}));
jest.mock('../../src/models/Project', () => ({ find: jest.fn(), findOne: jest.fn(), create: jest.fn() }));
jest.mock('../../src/models/notification', () => ({ find: jest.fn(), updateMany: jest.fn() }));
jest.mock('../../src/models/User', () => ({ find: jest.fn() }));
jest.mock('../../src/services/notificationService', () => ({
  notify: jest.fn(),
  notifyAdmins: jest.fn(),
}));
jest.mock('../../src/services/behaviorActivityService', () => ({ recordBehaviorActivity: jest.fn() }));
jest.mock('../../src/services/aiScamService', () => ({ scanJobPost: jest.fn() }));
jest.mock('../../src/controllers/reviewController', () => ({ ratingSummaries: jest.fn() }));
jest.mock('../../src/utils/publicResumeWork', () => ({ extractPublicResumeWork: jest.fn() }));

const Job = require('../../src/models/Job');
const JobApplication = require('../../src/models/JobApplication');
const Project = require('../../src/models/Project');
const Notification = require('../../src/models/notification');
const User = require('../../src/models/User');
const { notify } = require('../../src/services/notificationService');
const { recordBehaviorActivity } = require('../../src/services/behaviorActivityService');
const jobController = require('../../src/controllers/jobController');
const {
  getConversationState,
  messagesForProjectStart,
  SHORTLISTED_SYSTEM_MESSAGE,
  PROJECT_STARTED_SYSTEM_MESSAGE,
} = require('../../src/utils/applicationConversation');

const CLIENT_ID = '100000000000000000000001';
const FREELANCER_ID = '200000000000000000000002';
const JOB_ID = '300000000000000000000003';
const APPLICATION_ID = '400000000000000000000004';
const PROJECT_ID = '500000000000000000000005';

const project = (status = 'active') => ({
  _id: PROJECT_ID,
  job: JOB_ID,
  freelancer: FREELANCER_ID,
  status,
});
const hiredApplication = () => ({
  _id: APPLICATION_ID,
  job: JOB_ID,
  freelancer: FREELANCER_ID,
  status: 'accepted',
  messages: [],
});
const hiredJob = () => ({
  _id: JOB_ID,
  client: CLIENT_ID,
  hiredFreelancer: FREELANCER_ID,
  status: 'in_progress',
  title: 'Build a shop',
});

function response() {
  const res = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
}

const queryResult = (value) => ({
  select: jest.fn().mockReturnThis(),
  lean: jest.fn().mockResolvedValue(value),
});

function prepareMessageMocks({ application = hiredApplication(), job = hiredJob(), projectDoc = project() } = {}) {
  JobApplication.findById.mockResolvedValue(application);
  Job.findById.mockResolvedValue(job);
  Project.findOne.mockReturnValue({ select: jest.fn().mockResolvedValue(projectDoc) });
  JobApplication.findOneAndUpdate.mockResolvedValue({
    ...application,
    messages: [...application.messages, { sender: CLIENT_ID, text: 'Progress update', createdAt: new Date() }],
  });
  recordBehaviorActivity.mockResolvedValue({});
  notify.mockResolvedValue({});
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('Project conversation lifecycle', () => {
  it('keeps the hired thread writable throughout active delivery stages', () => {
    const state = getConversationState({
      application: hiredApplication(),
      job: hiredJob(),
      project: { ...project(), deliveries: [{ status: 'revision_requested' }, { status: 'submitted' }] },
    });
    expect(state).toMatchObject({
      type: 'project',
      label: 'Project conversation',
      readOnly: false,
      projectId: PROJECT_ID,
    });
  });

  it.each([
    ['completed', 'completed'],
    ['cancelled', 'cancelled'],
  ])('makes the hired thread read-only when the project is %s', (_status, projectStatus) => {
    const state = getConversationState({
      application: hiredApplication(),
      job: hiredJob(),
      project: project(projectStatus),
    });
    expect(state.readOnly).toBe(true);
    expect(state.readOnlyReason).toMatch(new RegExp(projectStatus));
  });

  it('closes non-hired threads with an explanation and closed jobs without a hire', () => {
    const notHired = getConversationState({
      application: { ...hiredApplication(), status: 'rejected' },
      job: hiredJob(),
      project: project(),
    });
    const jobClosed = getConversationState({
      application: { ...hiredApplication(), status: 'rejected' },
      job: { ...hiredJob(), status: 'closed', hiredFreelancer: undefined },
    });
    expect(notHired.readOnlyReason).toMatch(/not selected/i);
    expect(jobClosed.readOnlyReason).toMatch(/closed without a hire/i);
  });

  it('replaces the shortlisted system message with exactly one Project started message', () => {
    const history = messagesForProjectStart([
      { system: true, text: SHORTLISTED_SYSTEM_MESSAGE },
      { system: false, text: 'Can we discuss timing?' },
    ]);
    expect(history).toEqual(expect.arrayContaining([
      expect.objectContaining({ system: false, text: 'Can we discuss timing?' }),
      expect.objectContaining({ system: true, text: PROJECT_STARTED_SYSTEM_MESSAGE }),
    ]));
    expect(history.some((message) => message.text === SHORTLISTED_SYSTEM_MESSAGE)).toBe(false);
    expect(messagesForProjectStart(history).filter((message) => message.text === PROJECT_STARTED_SYSTEM_MESSAGE)).toHaveLength(1);
  });
});

describe('POST application message', () => {
  it.each([
    ['client', CLIENT_ID, FREELANCER_ID, `/freelancer/inbox?applicationId=${APPLICATION_ID}`],
    ['freelancer', FREELANCER_ID, CLIENT_ID, `/client/inbox?applicationId=${APPLICATION_ID}`],
  ])('accepts hired project messages from the %s and keeps monitoring and notifications', async (role, senderId, recipientId, link) => {
    prepareMessageMocks();
    const res = response();
    await jobController.postMessage({
      params: { appId: APPLICATION_ID },
      user: { _id: senderId, role, name: role },
      body: { text: 'Progress update' },
    }, res);

    expect(res.status).toHaveBeenCalledWith(201);
    expect(recordBehaviorActivity).toHaveBeenCalledWith(expect.objectContaining({
      eventType: 'MESSAGE_SENT',
      targetId: APPLICATION_ID,
      recipientId,
    }));
    expect(notify).toHaveBeenCalledWith(recipientId, expect.objectContaining({
      link,
    }));
  });

  it('rejects messages on a non-hired thread after hiring with a clear error', async () => {
    prepareMessageMocks({
      application: { ...hiredApplication(), status: 'rejected' },
    });
    const res = response();
    await jobController.postMessage({
      params: { appId: APPLICATION_ID },
      user: { _id: FREELANCER_ID, role: 'freelancer', name: 'Freelancer' },
      body: { text: 'Can I still join?' },
    }, res);

    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({ message: 'This applicant was not selected. The conversation is read-only.' });
    expect(JobApplication.findOneAndUpdate).not.toHaveBeenCalled();
    expect(recordBehaviorActivity).not.toHaveBeenCalled();
  });

  it.each([
    ['completed', 'The project is completed. This conversation is read-only.'],
    ['cancelled', 'The project was cancelled. This conversation is read-only.'],
  ])('rejects new messages after project %s', async (status, readOnlyReason) => {
    prepareMessageMocks({ projectDoc: project(status) });
    const res = response();
    await jobController.postMessage({
      params: { appId: APPLICATION_ID },
      user: { _id: CLIENT_ID, role: 'client', name: 'Client' },
      body: { text: 'Can you see this?' },
    }, res);

    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({ message: readOnlyReason });
    expect(JobApplication.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

describe('GET inbox conversations', () => {
  it('returns project labels and per-thread unread message notification counts', async () => {
    const hired = hiredApplication();
    const notHired = { ...hiredApplication(), _id: '600000000000000000000006', status: 'rejected' };
    Job.find
      .mockReturnValueOnce(queryResult([{ _id: JOB_ID }]))
      .mockReturnValueOnce(queryResult([{ ...hiredJob(), client: CLIENT_ID }]));
    JobApplication.find.mockReturnValue(queryResult([hired, notHired]));
    User.find.mockReturnValue(queryResult([
      { _id: CLIENT_ID, name: 'Client' },
      { _id: FREELANCER_ID, name: 'Freelancer' },
    ]));
    Project.find.mockReturnValue(queryResult([project()]));
    Notification.find.mockReturnValue(queryResult([
      { payload: { applicationId: APPLICATION_ID } },
      { payload: { applicationId: APPLICATION_ID } },
    ]));
    const res = response();

    await jobController.inbox({ user: { _id: CLIENT_ID, role: 'client' } }, res);

    const { conversations } = res.json.mock.calls[0][0];
    expect(conversations.find((item) => String(item.applicationId) === APPLICATION_ID)).toMatchObject({
      conversationLabel: 'Project conversation',
      readOnly: false,
      projectId: PROJECT_ID,
      unreadCount: 2,
    });
    expect(conversations.find((item) => String(item.applicationId) === notHired._id).readOnlyReason).toMatch(/not selected/i);
  });
});

describe('GET one conversation', () => {
  it('marks its unread message notifications as read and returns the project state', async () => {
    JobApplication.findById.mockResolvedValue({ ...hiredApplication(), viewedAt: new Date() });
    Job.findById.mockResolvedValue(hiredJob());
    Project.findOne.mockReturnValue({ select: jest.fn().mockResolvedValue(project()) });
    Notification.updateMany.mockResolvedValue({});
    const res = response();

    await jobController.getApplication({
      params: { appId: APPLICATION_ID },
      user: { _id: CLIENT_ID, role: 'client' },
    }, res);

    expect(Notification.updateMany).toHaveBeenCalledWith(
      { user: CLIENT_ID, type: 'application_message', read: false, 'payload.applicationId': APPLICATION_ID },
      { $set: { read: true, readAt: expect.any(Date) } },
    );
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      conversation: expect.objectContaining({ label: 'Project conversation', readOnly: false }),
    }));
  });
});

describe('Accepting an offer', () => {
  it('adds Project started and removes the old shortlist system message on hire', async () => {
    const application = {
      ...hiredApplication(),
      status: 'offered',
      offer: { agreedBudget: 600 },
      messages: [
        { system: true, text: SHORTLISTED_SYSTEM_MESSAGE },
        { sender: CLIENT_ID, text: 'Can you start Monday?' },
      ],
    };
    const job = { ...hiredJob(), status: 'open' };
    JobApplication.find.mockReturnValue({ select: jest.fn().mockResolvedValue([]) });
    JobApplication.findOne.mockResolvedValue(application);
    JobApplication.findOneAndUpdate.mockResolvedValue({ ...application, status: 'accepted' });
    JobApplication.updateOne.mockResolvedValue({});
    JobApplication.updateMany.mockResolvedValue({});
    Job.findById.mockResolvedValue(job);
    Job.findOneAndUpdate.mockResolvedValue({ ...job, status: 'in_progress' });
    Job.updateOne.mockResolvedValue({});
    Project.create.mockResolvedValue(project());
    notify.mockResolvedValue({});

    const res = response();
    await jobController.acceptOffer({
      params: { appId: APPLICATION_ID },
      user: { _id: FREELANCER_ID, role: 'freelancer', name: 'Freelancer' },
    }, res);

    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ project: expect.any(Object) }));
    expect(JobApplication.updateOne).toHaveBeenCalledWith(
      { _id: APPLICATION_ID },
      { $pull: { messages: { system: true, text: SHORTLISTED_SYSTEM_MESSAGE } } },
    );
    expect(JobApplication.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: APPLICATION_ID }),
      { $push: { messages: { $each: [expect.objectContaining({ system: true, text: PROJECT_STARTED_SYSTEM_MESSAGE })], $slice: -300 } } },
    );
  });
});
