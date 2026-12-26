import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { disableStaff, enableStaff, reloadStaffRoles } from './actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = '00000000-0000-4000-8000-000000000001',
  other = '00000000-0000-4000-8000-000000000002',
  approval = '00000000-0000-4000-8000-000000000003';
const reason = 'Synthetic staff access receipt verification';
const accountPath = `/api/v1/admin/users/${id}`,
  accessPath = `/api/v1/admin/staff/${id}`;
const read = { method: 'GET', cache: 'no-store', expectedStatus: 200 };
const live = {
  account: { userId: id },
  roles: [
    { role: 'SUPPORT', active: true },
    { role: 'USER', active: true },
    { role: 'ADMIN', active: false },
  ],
};
const none = { account: { userId: id }, roles: [{ role: 'USER', active: true }] };
const disabled = { userId: id, rolesRemoved: ['SUPPORT'], sessionsRevoked: 2 };
const enabled = {
  userId: id,
  restored: ['SUPPORT'],
  pendingApprovals: [approval],
  skipped: ['SUPER_ADMIN: break-glass, request it through approval'],
};
beforeEach(() => vi.resetAllMocks());
it('disable exact owner current grants and native200 actual structured counts', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(live)
    .mockResolvedValueOnce({ ...disabled, unneeded: 'ignore' });
  const r = await disableStaff(id, ['SUPPORT'], ` ${reason} `);
  expect(r.disabled).toEqual(disabled);
  expect(r.success).toContain('2 session(s) ended');
  expect(api).toHaveBeenNthCalledWith(1, accountPath, read);
  expect(api).toHaveBeenNthCalledWith(2, `${accessPath}/disable`, {
    method: 'POST',
    expectedStatus: 200,
    justification: reason,
  });
});
it.each([
  { ...disabled, userId: other },
  { ...disabled, sessionsRevoked: -1 },
  { ...disabled, sessionsRevoked: '0' },
  { ...disabled, rolesRemoved: ['USER'] },
  { ...disabled, rolesRemoved: ['SUPPORT', 'SUPPORT'] },
  null,
])('wrong disable receipt never success or replay %j', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce(live).mockResolvedValueOnce(raw);
  const r = await disableStaff(id, ['SUPPORT'], reason);
  expect(r.actionUnconfirmed).toBe(true);
  expect(r.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(2);
});
it('enable exact owner no active staff grants and receipt separately restores, approves and skips', async () => {
  vi.mocked(api).mockResolvedValueOnce(none).mockResolvedValueOnce(enabled);
  const r = await enableStaff(id, [], reason);
  expect(r.enabled).toEqual(enabled);
  expect(r.success).toContain('1 waiting for approval');
  expect(api).toHaveBeenNthCalledWith(1, accountPath, read);
  expect(api).toHaveBeenNthCalledWith(2, `${accessPath}/enable`, {
    method: 'POST',
    expectedStatus: 200,
    justification: reason,
  });
});
it.each([
  { ...enabled, userId: other },
  { ...enabled, restored: ['ADMIN'] },
  { ...enabled, restored: ['SUPER_ADMIN'] },
  { ...enabled, restored: ['TRUST_SAFETY_ADMIN'] },
  { ...enabled, restored: ['SUPPORT', 'SUPPORT'] },
  { ...enabled, pendingApprovals: ['invalid'] },
  { ...enabled, pendingApprovals: [approval, approval] },
  { ...enabled, skipped: ['Unexpected data'] },
  null,
])('wrong enable receipt never confirmed %j', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce(none).mockResolvedValueOnce(raw);
  const r = await enableStaff(id, [], reason);
  expect(r.actionUnconfirmed).toBe(true);
  expect(r.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  none,
  { account: { userId: other }, roles: live.roles },
  { account: { userId: id }, roles: [{ role: 'MODERATOR', active: true }] },
  { account: { userId: id }, roles: null },
])('stale/wrong grant snapshot blocks disable before mutation %j', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce(raw);
  const r = await disableStaff(id, ['SUPPORT'], reason);
  expect(r.actionUnconfirmed).toBe(true);
  expect(api).toHaveBeenCalledTimes(1);
});
it('fresh active role appearing before enable stops stale action', async () => {
  vi.mocked(api).mockResolvedValueOnce(live);
  expect((await enableStaff(id, [], reason)).actionUnconfirmed).toBe(true);
  expect(api).toHaveBeenCalledTimes(1);
});
it('native STEP_UP_REQUIRED remains exact factor request, no automatic replay', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(live)
    .mockRejectedValueOnce(
      new ApiError(
        403,
        { error: { code: 'STEP_UP_REQUIRED', message: 'Synthetic step-up' } },
        'fixture',
      ),
    );
  const r = await disableStaff(id, ['SUPPORT'], reason);
  expect(r.needsStepUp).toBe(true);
  expect(r.actionUnconfirmed).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(2);
});
it('no-open-disablement 404 preserves fresh read requirement', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(none)
    .mockRejectedValueOnce(
      new ApiError(
        404,
        { error: { code: 'NOT_FOUND', message: 'No open disablement' } },
        'fixture',
      ),
    );
  const r = await enableStaff(id, [], reason);
  expect(r.actionUnconfirmed).toBe(true);
  expect(r.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(2);
});
it('no receipt after transport failure never replays either staff write', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(live)
    .mockRejectedValueOnce(new Error('transport'))
    .mockResolvedValueOnce(none)
    .mockRejectedValueOnce(new Error('transport'));
  expect((await disableStaff(id, ['SUPPORT'], reason)).actionUnconfirmed).toBe(true);
  expect((await enableStaff(id, [], reason)).actionUnconfirmed).toBe(true);
  expect(api).toHaveBeenCalledTimes(4);
});
it('read projects only exact current staff role names; never account, old grants, session or contact data', async () => {
  vi.mocked(api).mockResolvedValueOnce({
    ...live,
    account: { ...live.account, email: 'do-not-return@example.invalid' },
    sessions: [{ token: 'never-return' }],
  });
  const r = await reloadStaffRoles(id);
  expect(r.roles).toEqual(['SUPPORT']);
  expect(r.success).toBeUndefined();
  expect(JSON.stringify(r)).not.toContain('never-return');
  expect(JSON.stringify(r)).not.toContain('do-not-return');
});
