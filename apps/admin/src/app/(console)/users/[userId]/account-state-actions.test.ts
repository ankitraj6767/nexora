import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { changeAccountState, reloadAccountState } from './actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const user = '00000000-0000-4000-8000-000000000001',
  other = '00000000-0000-4000-8000-000000000002';
const path = `/api/v1/admin/users/${user}`,
  reason = 'Synthetic account state review reason';
const read = { method: 'GET', cache: 'no-store', expectedStatus: 200 };
const active = { userId: user, state: 'ACTIVE' };
beforeEach(() => vi.resetAllMocks());
it('exact displayed owner/state first, native exact200 target receipt; no session count inferred', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ account: active })
    .mockResolvedValueOnce({ userId: user, state: 'SUSPENDED', other: 'not returned' });
  const result = await changeAccountState(user, 'ACTIVE', 'SUSPENDED', ` ${reason} `);
  expect(result.confirmedAccountState).toEqual({ userId: user, state: 'SUSPENDED' });
  expect(result.success).toBe('Account moved to SUSPENDED.');
  expect(api).toHaveBeenNthCalledWith(1, path, read);
  expect(api).toHaveBeenNthCalledWith(2, `${path}/state`, {
    method: 'POST',
    expectedStatus: 200,
    body: { state: 'SUSPENDED', reason },
    justification: reason,
  });
});
it.each([
  { account: { userId: other, state: 'ACTIVE' } },
  { account: { userId: user, state: 'SUSPENDED' } },
  { account: { userId: user, state: 'DELETED' } },
  { account: null },
  null,
])('stale displayed state prevents any write %j', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce(raw);
  const r = await changeAccountState(user, 'ACTIVE', 'SUSPENDED', reason);
  expect(r.accountStateUnconfirmed).toBe(true);
  expect(r.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(1);
});
it.each([
  { userId: other, state: 'SUSPENDED' },
  { userId: user, state: 'ACTIVE' },
  { userId: user, state: 'UNKNOWN' },
  null,
])('wrong native state receipt never success/automatic replay %j', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce({ account: active }).mockResolvedValueOnce(raw);
  const r = await changeAccountState(user, 'ACTIVE', 'SUSPENDED', reason);
  expect(r.accountStateUnconfirmed).toBe(true);
  expect(r.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  { status: 403, code: 'STEP_UP_REQUIRED', field: 'needsStepUp' },
  { status: 403, code: 'MFA_REQUIRED', field: 'needsPasskey' },
  { status: 403, code: 'FORBIDDEN', field: 'error' },
  { status: 409, code: 'APPROVAL_REQUIRED', field: 'error' },
] as const)(
  'native $code remains a definite refusal preserving existing step-up/approval',
  async ({ status, code, field }) => {
    vi.mocked(api)
      .mockResolvedValueOnce({ account: active })
      .mockRejectedValueOnce(
        new ApiError(status, { error: { code, message: 'Synthetic refusal' } }, 'fixture'),
      );
    const r = await changeAccountState(user, 'ACTIVE', 'BANNED', reason);
    expect(r[field]).toBeTruthy();
    expect(r.accountStateUnconfirmed).toBeUndefined();
    expect(api).toHaveBeenCalledTimes(2);
  },
);
it.each([
  new Error('transport'),
  new ApiError(503, { error: { code: 'FORBIDDEN', message: 'Synthetic unknown' } }, 'fixture'),
])('lost mutation reply remains unconfirmed %j', async (error) => {
  vi.mocked(api).mockResolvedValueOnce({ account: active }).mockRejectedValueOnce(error);
  const r = await changeAccountState(user, 'ACTIVE', 'SUSPENDED', reason);
  expect(r.accountStateUnconfirmed).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
});
it('unknown account state read does not falsely attribute an earlier change', async () => {
  vi.mocked(api).mockResolvedValueOnce({
    account: { userId: user, state: 'BANNED', contact: 'never-return@example.invalid' },
    roles: ['private'],
  });
  const r = await reloadAccountState(user);
  expect(r.currentAccountState).toEqual({ userId: user, state: 'BANNED' });
  expect(r.success).toBeUndefined();
  expect(JSON.stringify(r)).not.toContain('never-return');
  expect(api).toHaveBeenCalledExactlyOnceWith(path, read);
});
it('no state mutation when same state or invalid terminal transition displayed', async () => {
  expect((await changeAccountState(user, 'BANNED', 'BANNED', reason)).error).toBeDefined();
  expect((await changeAccountState(user, 'DELETED', 'ACTIVE', reason)).error).toBeDefined();
  expect(api).not.toHaveBeenCalled();
});

it('independent account read carries exact sanitized sessions, not write-inferred absence', async () => {
  const session = {
    sessionId: other,
    createdAt: '2026-12-25T00:00:00Z',
    lastSeenAt: '2026-12-25T00:01:00Z',
    authMethods: ['pwd'],
  };
  vi.mocked(api).mockResolvedValueOnce({
    account: { userId: user, state: 'SUSPENDED' },
    sessions: [{ ...session, token: 'never-return' }],
  });
  const result = await reloadAccountState(user);
  expect(result.currentSessions).toEqual([session]);
  expect(JSON.stringify(result)).not.toContain('never-return');
  expect(api).toHaveBeenCalledExactlyOnceWith(path, read);
});
it('independent exact zero session receipt differs from malformed current sessions', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ account: active, sessions: [] })
    .mockResolvedValueOnce({ account: active, sessions: [{}] });
  expect((await reloadAccountState(user)).currentSessions).toEqual([]);
  expect((await reloadAccountState(user)).currentSessions).toBeNull();
});
