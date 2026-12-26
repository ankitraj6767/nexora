import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  checkedPageDetails,
  checkedRoster,
  checkedVerification,
  readManagedPage,
} from './page-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '00000000-0000-4000-8000-000000000001';
const id = '00000000-0000-4000-8000-000000000002';
const other = '00000000-0000-4000-8000-000000000003';
const request = '00000000-0000-4000-8000-000000000004';
const date = '2026-12-26T00:00:00Z';
const page = {
  id,
  ownerUserId: owner,
  name: 'Synthetic page',
  slug: 'synthetic-page',
  category: 'Business',
  state: 'PUBLISHED',
  verified: false,
  followerCount: 0,
  viewerRole: 'ADMIN',
  viewerFollows: false,
  canPublish: true,
  createdAt: date,
};
const row = {
  userId: owner,
  role: 'ADMIN',
  since: date,
  handle: 'fixture',
  displayName: 'Synthetic person',
};
const pending = {
  id: request,
  pageId: id,
  requestedBy: owner,
  state: 'PENDING',
  createdAt: date,
  decidedAt: null,
};
const me = { userId: owner, isSelf: true },
  read = { expectedStatus: 200, cache: 'no-store' };
beforeEach(() => vi.resetAllMocks());
it('native actual current owner and exact page/role, roster since and verification same target', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce([row])
    .mockResolvedValueOnce([pending]);
  expect(await readManagedPage(id)).toMatchObject({
    status: 'ready',
    page: { id, viewerRole: 'ADMIN', editable: { id, role: 'ADMIN' } },
    roster: { status: 'ready', value: [row] },
    verification: { status: 'ready', value: [{ id: request, state: 'PENDING', createdAt: date }] },
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/pages/' + id, read);
  expect(api).toHaveBeenNthCalledWith(3, '/api/v1/pages/' + id + '/roles', read);
  expect(api).toHaveBeenNthCalledWith(4, '/api/v1/pages/' + id + '/verification', read);
});
it.each([
  { ...page, id: other },
  { ...page, ownerUserId: 'bad' },
  { ...page, viewerRole: 'OWNER' },
  { ...page, viewerRole: 'EDITOR' },
  { ...page, state: ['PUBLISHED'] },
  { ...page, state: 'DRAFT' },
  { ...page, createdAt: '2026-02-30T00:00:00Z' },
  { ...page, followerCount: -1 },
  { ...page, verified: 'false' },
  { ...page, description: 42 },
])('wrong target/identity or invalid page cannot enable edits %j', (raw) =>
  expect(checkedPageDetails(raw, id, owner)).toBeNull(),
);
it.each(['EDITOR', 'ANALYST'] as const)(
  'native %s keeps allowed roster, no admin verification read',
  async (role) => {
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: other, isSelf: true })
      .mockResolvedValueOnce({ ...page, viewerRole: role, canPublish: role === 'EDITOR' })
      .mockResolvedValueOnce([{ ...row, userId: other, role }]);
    expect(await readManagedPage(id)).toMatchObject({
      status: 'ready',
      page: { viewerRole: role, editable: null },
      roster: { status: 'ready' },
      verification: null,
    });
    expect(api).toHaveBeenCalledTimes(3);
  },
);
it('public no-role is denied for management, no roster or verification read', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: other, isSelf: true })
    .mockResolvedValueOnce({ ...page, viewerRole: null, canPublish: false });
  expect(await readManagedPage(id)).toEqual({ status: 'denied' });
  expect(api).toHaveBeenCalledTimes(2);
});
it('roster since is real and same actor role cannot conflict, no fake date or duplicate', () => {
  expect(checkedRoster([row], owner, 'ADMIN')).toEqual([row]);
  expect(checkedRoster([{ ...row, since: null, addedAt: date }], owner, 'ADMIN')).toBeNull();
  expect(checkedRoster([{ ...row, role: 'EDITOR' }], owner, 'ADMIN')).toBeNull();
  expect(checkedRoster([row, row], owner, 'ADMIN')).toBeNull();
  expect(checkedRoster([], owner, 'ADMIN')).toEqual([]);
});
it('history exact target, unique pending, terminal decidedAt cannot precede request', () => {
  expect(checkedVerification([pending], id)).toEqual([
    { id: request, state: 'PENDING', createdAt: date },
  ]);
  expect(checkedVerification([{ ...pending, pageId: other }], id)).toBeNull();
  expect(checkedVerification([pending, { ...pending, id: other }], id)).toBeNull();
  expect(checkedVerification([{ ...pending, state: 'APPROVED' }], id)).toBeNull();
  expect(
    checkedVerification([{ ...pending, state: 'REJECTED', decidedAt: '2026-12-25T23:59:59Z' }], id),
  ).toBeNull();
  expect(
    checkedVerification([{ ...pending, state: 'APPROVED', decidedAt: date }], id),
  ).toHaveLength(1);
});
it('native missing/denied/corrupt distinguish; no unauthorized further reads', async () => {
  expect(await readManagedPage('bad')).toEqual({ status: 'missing' });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockRejectedValueOnce(
      new ApiError(404, { error: { code: 'NOT_FOUND', message: 'Not found' } }, ''),
    );
  expect(await readManagedPage(id)).toEqual({ status: 'missing' });
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
    );
  expect(await readManagedPage(id)).toEqual({ status: 'denied' });
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce({ ...page, id: other });
  expect(await readManagedPage(id)).toEqual({ status: 'unavailable' });
  expect(api).toHaveBeenCalledTimes(6);
});
it('failed admin verification and corrupt roster unavailable, never substitutes empty arrays', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce([{}])
    .mockRejectedValueOnce(
      new ApiError(503, { error: { code: 'UNAVAILABLE', message: 'Unavailable' } }, ''),
    );
  expect(await readManagedPage(id)).toMatchObject({
    status: 'ready',
    roster: { status: 'unavailable' },
    verification: { status: 'unavailable' },
  });
});
