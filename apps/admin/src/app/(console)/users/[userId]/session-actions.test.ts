import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { endAllSessions, endSession, reloadSessions } from './actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const user = '00000000-0000-4000-8000-000000000001',
  session = '00000000-0000-4000-8000-000000000002',
  other = '00000000-0000-4000-8000-000000000003';
const path = `/api/v1/admin/users/${user}`;
const reason = 'Synthetic session revocation reason';
const live = {
  sessionId: session,
  platform: 'admin',
  appVersion: '0.1.0',
  approximateCity: 'Synthetic city',
  createdAt: '2026-12-25T12:00:00Z',
  lastSeenAt: '2026-12-25T12:01:00Z',
  authMethods: ['pwd'],
};
beforeEach(() => vi.resetAllMocks());
it('single session exact count one, existing scoped URL and no added step-up', async () => {
  vi.mocked(api).mockResolvedValueOnce({ sessionsEnded: 1 });
  const result = await endSession(user, session);
  expect(result.sessionsEnded).toBe(1);
  expect(result.success).toContain('Session ended');
  expect(api).toHaveBeenCalledExactlyOnceWith(`${path}/sessions/${session}?reason=ADMIN_REVOKE`, {
    method: 'DELETE',
    expectedStatus: 200,
  });
});
it.each([undefined, null, {}, { sessionsEnded: 0 }, { sessionsEnded: 2 }, { sessionsEnded: '1' }])(
  'single malformed receipt does not confirm or retry %j',
  async (raw) => {
    vi.mocked(api).mockResolvedValueOnce(raw);
    const r = await endSession(user, session);
    expect(r.check).toBe(true);
    expect(r.success).toBeUndefined();
    expect(api).toHaveBeenCalledTimes(1);
  },
);
it.each([0, 1, 12])('all exact count %i is truthful including zero', async (count) => {
  vi.mocked(api).mockResolvedValueOnce({ sessionsEnded: count });
  const r = await endAllSessions(user, ` ${reason} `);
  expect(r.sessionsEnded).toBe(count);
  expect(r.success).toContain(
    count === 0 ? 'no live sessions to end' : `${count} session(s) ended`,
  );
  expect(api).toHaveBeenCalledExactlyOnceWith(`${path}/sessions`, {
    method: 'DELETE',
    expectedStatus: 200,
    justification: reason,
  });
});
it.each([
  undefined,
  null,
  {},
  { sessionsEnded: -1 },
  { sessionsEnded: 2.5 },
  { sessionsEnded: '0' },
  { sessionsEnded: Infinity },
  { sessionsEnded: 2147483648 },
])('all invalid count never defaults to zero %j', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce(raw);
  const r = await endAllSessions(user, reason);
  expect(r.check).toBe(true);
  expect(r.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(1);
});
it.each([404, 408, 500])('stale/ambiguous native failure %i needs readback', async (status) => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(status, { error: { code: 'NOT_FOUND', message: 'Synthetic refusal' } }, 'fixture'),
  );
  const r = await endSession(user, session);
  expect(r.check).toBe(true);
  expect(r.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(1);
});
it('authorization refusal stays named and never attempts duplicate revocation', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'fixture'),
  );
  const r = await endSession(user, session);
  expect(r.error).toContain('security:session:revoke:any');
  expect(r.check).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(1);
});
it('exact owner read projects session data only; never other account fields or unexpected token material', async () => {
  vi.mocked(api).mockResolvedValueOnce({
    account: { userId: user, email: 'do-not-return@example.invalid' },
    roles: [{ secret: 'do not return' }],
    sessions: [{ ...live, token: 'never-return-this' }],
  });
  const r = await reloadSessions(user);
  expect(r.sessions).toEqual([live]);
  expect(r.success).toBeUndefined();
  expect(JSON.stringify(r)).not.toContain('never-return-this');
  expect(JSON.stringify(r)).not.toContain('do-not-return');
  expect(api).toHaveBeenCalledExactlyOnceWith(path, {
    method: 'GET',
    cache: 'no-store',
    expectedStatus: 200,
  });
});
it.each([
  { account: { userId: other }, sessions: [live] },
  { account: { userId: user }, sessions: [live, live] },
  { account: { userId: user }, sessions: [{ ...live, sessionId: 'invalid' }] },
  { account: { userId: user }, sessions: [{ ...live, authMethods: null }] },
  { account: { userId: user }, sessions: null },
  null,
])('malformed read is not an empty list %j', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce(raw);
  const r = await reloadSessions(user);
  expect(r.sessions).toBeUndefined();
  expect(r.error).toBeDefined();
  expect(api).toHaveBeenCalledTimes(1);
});
it('true empty owner read is a valid fresh list', async () => {
  vi.mocked(api).mockResolvedValueOnce({ account: { userId: user }, sessions: [] });
  expect((await reloadSessions(user)).sessions).toEqual([]);
});
