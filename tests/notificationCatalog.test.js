jest.mock('../src/models/notification', () => ({
  create: jest.fn(),
}));

jest.mock('../src/models/User', () => ({
  findById: jest.fn(),
}));

const Notification = require('../src/models/notification');
const User = require('../src/models/User');
const { MODERATION_NOTIFICATION_TYPES, NOTIFICATION_CATALOG } = require('../src/utils/notificationCatalog');
const { notify } = require('../src/services/notificationService');

const USER_ID = '507f1f77bcf86cd799439011';

function dataFor(type) {
  const data = { recordId: '507f1f77bcf86cd799439012', strikeCount: 2, endsAt: '2026-12-15T00:00:00.000Z' };
  if (type === 'content_moderation_appeal_result') data.outcome = 'overturned';
  if (type === 'moderation_review_required') data.appeal = true;
  if (type === 'account_suspended') data.reason = 'Temporary account suspension.';
  if (type === 'account_removed') data.reason = 'Admin review completed.';
  return data;
}

beforeEach(() => {
  jest.clearAllMocks();
  Notification.create.mockResolvedValue({ _id: 'notification-id' });
});

test.each(MODERATION_NOTIFICATION_TYPES)('%s persists a notification rendered by the catalog', async (type) => {
  const role = type === 'moderation_review_required' ? 'admin' : 'freelancer';
  User.findById.mockReturnValue({
    select: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue({ _id: USER_ID, name: 'Test User', role, email: 'user@example.com' }),
    }),
  });
  const data = dataFor(type);
  const definition = NOTIFICATION_CATALOG[type];
  const built = definition.build(data, { role, name: 'Test User' });

  const saved = await notify(USER_ID, { type, data, email: false });

  expect(saved).toEqual({ _id: 'notification-id' });
  expect(Notification.create).toHaveBeenCalledWith(expect.objectContaining({
    user: USER_ID,
    type,
    category: definition.category,
    title: built.title,
    message: built.message,
    link: built.link,
    severity: definition.severity,
    payload: data,
  }));
});
