import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  checkedAccountDetail,
  checkedSelfId,
  readAccountDetail,
  readAccountSelf,
  readOwnRoleGrants,
} from './account-detail-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = '00000000-0000-4000-8000-000000000001',
  other = '00000000-0000-4000-8000-000000000002';
const at = '2026-12-27T12:00:00.123456789Z';
const account = {
  userId: id,
  handle: 'synthetic_user',
  displayName: 'Synthetic reviewer',
  state: 'ACTIVE',
  ageBand: 'ADULT_18_PLUS',
  accountType: 'PERSONAL',
  region: 'ROW',
  locale: 'en-IN',
  staff: true,
  restrictedProcessing: false,
  createdAt: at,
  lastActiveAt: at,
};
const grant = {
  grantId: '00000000-0000-4000-8000-000000000003',
  role: 'USER',
  active: true,
  grantedAt: at,
};
const expired = {
  grantId: '00000000-0000-4000-8000-000000000004',
  role: 'MODERATOR',
  active: false,
  grantedAt: at,
  grantedBy: other,
  expiresAt: at,
  justification: 'Synthetic legacy grant',
};
const session = {
  sessionId: '00000000-0000-4000-8000-000000000005',
  createdAt: at,
  lastSeenAt: at,
  authMethods: ['pwd'],
  platform: 'admin',
};
const detail = { account, roles: [grant, expired], sessions: [session] };
beforeEach(() => vi.clearAllMocks());
it('checks exact selected target, legitimate default and expired grants and existing scoped session fields', () => {
  expect(checkedAccountDetail(detail, id)).toMatchObject(detail);
  expect(checkedAccountDetail({ account, roles: [], sessions: [] }, id)).toMatchObject({
    account,
    roles: [],
    sessions: [],
  });
  const raw = {
    ...detail,
    account: { ...account, email: 'do-not-project@example.invalid' },
    sessions: [{ ...session, token: 'do-not-project' }],
    roles: [{ ...grant, unrelated: 'do-not-project' }],
  };
  const result = checkedAccountDetail(raw, id);
  expect(result).not.toBeNull();
  expect(JSON.stringify(result)).not.toContain('do-not-project');
});
it('keeps actual optional age and last request absent rather than inventing values', () => {
  const raw = {
    ...detail,
    account: { ...account, ageBand: null, lastActiveAt: null },
    roles: [{ ...grant, grantedBy: null, expiresAt: null }],
  };
  const result = checkedAccountDetail(raw, id);
  expect(result).not.toBeNull();
  expect(result?.account.ageBand).toBeUndefined();
  expect(result?.account.lastActiveAt).toBeUndefined();
  expect(result?.roles[0]?.grantedBy).toBeUndefined();
});
it.each([
  [{ ...detail, account: { ...account, userId: other } }, 'mismatched account'],
  [{ ...detail, account: { ...account, userId: 'bad' } }, 'malformed account id'],
  [{ ...detail, account: { ...account, state: 'UNKNOWN' } }, 'unknown state'],
  [{ ...detail, account: { ...account, staff: 'false' } }, 'false boolean'],
  [{ ...detail, account: { ...account, createdAt: '2026-02-31T12:00:00Z' } }, 'invalid timestamp'],
  [{ ...detail, account: { ...account, ageBand: 'UNKNOWN' } }, 'unknown actual age band'],
  [{ ...detail, roles: undefined }, 'missing grant list'],
  [{ ...detail, roles: [grant, grant] }, 'duplicate grant id'],
  [{ ...detail, roles: [{ ...grant, role: 'UNKNOWN' }] }, 'wrong role'],
  [{ ...detail, roles: [{ ...grant, active: 'true' }] }, 'unconfirmed active grant'],
  [{ ...detail, sessions: undefined }, 'missing session list'],
  [{ ...detail, sessions: [session, session] }, 'duplicate session id'],
  [
    { ...detail, sessions: [{ ...session, authMethods: ['pwd', null] }] },
    'unknown auth method shape',
  ],
  [{ ...detail, sessions: [{ ...session, lastSeenAt: '2026-12-27' }] }, 'noninstant session time'],
] as const)('rejects whole selected receipt %s %s', (raw, label) =>
  expect(checkedAccountDetail(raw, id), label).toBeNull(),
);
it('requires native self marker and exact current UUID rather than inferring target identity', () => {
  expect(checkedSelfId({ userId: other, isSelf: true, contact: 'not projected' })).toBe(other);
  expect(checkedSelfId({ userId: id })).toBeNull();
  expect(checkedSelfId({ userId: id, isSelf: false })).toBeNull();
  expect(checkedSelfId({ userId: 'bad', isSelf: true })).toBeNull();
});
it('uses exact selected target and native200; malformed and wrong receipts are unconfirmed', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(detail)
    .mockResolvedValueOnce({ ...detail, account: { ...account, userId: other } })
    .mockResolvedValueOnce({ userId: other, isSelf: true })
    .mockResolvedValueOnce({ userId: id, isSelf: false });
  expect(await readAccountDetail(id)).toMatchObject({ status: 'ok', data: detail });
  expect(await readAccountDetail(id)).toMatchObject({ status: 'error' });
  expect(await readAccountSelf()).toEqual({ status: 'ok', data: other });
  expect(await readAccountSelf()).toMatchObject({ status: 'error' });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/admin/users/' + id, {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(api).toHaveBeenNthCalledWith(3, '/api/v1/users/me', {
    expectedStatus: 200,
    cache: 'no-store',
  });
});
it('retains native404 and403 distinctly and avoids reading malformed target values', async () => {
  expect(await readAccountDetail('bad')).toEqual({ status: 'not-found' });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api)
    .mockRejectedValueOnce(
      new ApiError(404, { error: { code: 'USER_NOT_FOUND', message: 'Missing' } }, 'Missing'),
    )
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'Denied'),
    )
    .mockRejectedValueOnce(new Error('Synthetic unavailable'));
  expect(await readAccountDetail(id)).toEqual({ status: 'not-found' });
  expect(await readAccountDetail(id)).toEqual({ status: 'forbidden' });
  expect(await readAccountDetail(id)).toMatchObject({ status: 'error' });
});

it('reads bare own role grants only after exact current native identity, not an unconfirmed target', async () => {
  const unavailable = { status: 'error', message: 'Synthetic unknown self' } as const;
  expect(await readOwnRoleGrants(unavailable)).toEqual(unavailable);
  expect(await readOwnRoleGrants({ status: 'forbidden' })).toEqual({ status: 'forbidden' });
  expect(await readOwnRoleGrants({ status: 'ok', data: 'invalid' })).toMatchObject({
    status: 'error',
  });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api)
    .mockResolvedValueOnce([grant, expired])
    .mockResolvedValueOnce([{ ...grant, active: 'true' }]);
  expect(await readOwnRoleGrants({ status: 'ok', data: other })).toMatchObject({
    status: 'ok',
    data: [grant, expired],
  });
  expect(api).toHaveBeenCalledWith('/api/v1/admin/users/' + other + '/roles', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(await readOwnRoleGrants({ status: 'ok', data: other })).toMatchObject({ status: 'error' });
});
