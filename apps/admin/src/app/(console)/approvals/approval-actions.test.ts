import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import type { Approval } from '@/lib/types';
import {
  approveRequest,
  cancelRequest,
  rejectRequest,
  requestRoleGrant,
  requestBan,
} from './actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const id = '00000000-0000-4000-8000-000000000001';
const requester = '00000000-0000-4000-8000-000000000002';
const target = '00000000-0000-4000-8000-0000000000ab';
const reviewer = '00000000-0000-4000-8000-000000000004';
const other = '00000000-0000-4000-8000-000000000005';
const createdAt = '2026-12-01T00:00:00Z',
  expiresAt = '2026-12-02T00:00:00Z',
  decidedAt = '2026-12-01T12:00:00Z';
const reason = 'Synthetic role grant justification',
  note = 'Independent synthetic reviewer note';
const pending: Approval = {
  id,
  requesterId: requester,
  targetUserId: target,
  role: 'ADMIN',
  scope: 'ROLE_GRANT:ADMIN',
  action: 'ROLE_GRANT',
  status: 'PENDING',
  createdAt,
  expiresAt,
  justification: reason,
};
const approved = {
  ...pending,
  status: 'APPROVED',
  deciderId: reviewer,
  decidedAt,
  executedAt: decidedAt,
  decisionNote: note,
};
const rejected = {
  ...pending,
  status: 'REJECTED',
  deciderId: reviewer,
  decidedAt,
  decisionNote: note,
};
const cancelled = { ...pending, status: 'CANCELLED', decidedAt, decisionNote: note };
const ban = { ...pending, role: null, scope: 'ACCOUNT_BAN', action: 'ACCOUNT_BAN' };
const read = { method: 'GET', cache: 'no-store', expectedStatus: 200 };
const path = `/api/v1/admin/approvals/${id}`;
beforeEach(() => vi.resetAllMocks());

it.each([
  [approveRequest, approved, 'approve', reviewer, 'Approved and carried out'],
  [rejectRequest, rejected, 'reject', reviewer, 'Rejected'],
  [cancelRequest, cancelled, 'cancel', requester, 'Cancelled'],
] as const)(
  'requires exact actor, pending target, decision and execution receipt: %s',
  async (action, receipt, verb, actor, success) => {
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: actor })
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(receipt);
    const result = await action(pending, actor, ` ${note} `);
    expect(result.approval).toEqual(receipt);
    expect(result.success).toContain(success);
    expect(vi.mocked(api).mock.calls).toEqual([
      ['/api/v1/users/me', read],
      [path, read],
      [`${path}/${verb}`, { method: 'POST', body: { note }, expectedStatus: 200 }],
    ]);
  },
);
it('rejects same requester/target approvals and nonowner cancellation before any API call', async () => {
  expect((await approveRequest(pending, requester, note)).error).toBeTruthy();
  expect((await approveRequest(pending, target, note)).error).toBeTruthy();
  expect((await rejectRequest(pending, requester, note)).error).toBeTruthy();
  expect((await cancelRequest(pending, reviewer, note)).error).toBeTruthy();
  expect(api).not.toHaveBeenCalled();
});
it('actor changed since page rendered, sends no decision', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect((await approveRequest(pending, reviewer, note)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(1);
});
it.each([
  { ...pending, id: other },
  { ...pending, targetUserId: other },
  { ...pending, requesterId: other },
  { ...pending, justification: 'Changed justification' },
  { ...pending, expiresAt: '2026-12-03T00:00:00Z' },
  {
    ...pending,
    role: 'SUPER_ADMIN',
    scope: 'ROLE_GRANT:SUPER_ADMIN',
    grantExpiresAt: '2026-12-03T00:00:00Z',
  },
  { ...pending, status: 'EXPIRED' },
  null,
])('stale or malformed pending request never sends decision: %j', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce({ userId: reviewer }).mockResolvedValueOnce(raw);
  const result = await approveRequest(pending, reviewer, note);
  expect(result.check).toBe(true);
  expect(result.error).toContain('No action was attempted');
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  { ...approved, targetUserId: other },
  { ...approved, deciderId: other },
  { ...approved, deciderId: requester },
  { ...approved, executedAt: null },
  { ...approved, executedAt: '2026-12-01T13:00:00Z' },
  { ...approved, status: 'REJECTED' },
  { ...approved, decisionNote: 'Different' },
  null,
])('never claims a mismatched execution receipt: %j', async (raw) => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: reviewer })
    .mockResolvedValueOnce(pending)
    .mockResolvedValueOnce(raw);
  const result = await approveRequest(pending, reviewer, note);
  expect(result.check).toBe(true);
  expect(result.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(3);
});
it('reject and cancel receipts cannot claim a decision that executed', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: reviewer })
    .mockResolvedValueOnce(pending)
    .mockResolvedValueOnce({ ...rejected, executedAt: decidedAt });
  expect((await rejectRequest(pending, reviewer, note)).check).toBe(true);
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: requester })
    .mockResolvedValueOnce(pending)
    .mockResolvedValueOnce({ ...cancelled, deciderId: requester });
  expect((await cancelRequest(pending, requester, note)).check).toBe(true);
});
it('explicit fresh MFA refusal is preserved and every later confirmed action rechecks actor and pending state', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: reviewer })
    .mockResolvedValueOnce(pending)
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'STEP_UP_REQUIRED', message: 'Fresh MFA' } }, 'fixture'),
    );
  expect((await approveRequest(pending, reviewer, note)).needsStepUp).toBe(true);
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: reviewer })
    .mockResolvedValueOnce({ ...pending, status: 'EXPIRED' });
  expect((await approveRequest(pending, reviewer, note)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(5);
});
it.each([404, 408, 409, 503])(
  'ambiguous decision %i never retries or reads as success',
  async (status) => {
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: reviewer })
      .mockResolvedValueOnce(pending)
      .mockRejectedValueOnce(
        new ApiError(status, { error: { code: 'TEST', message: 'Synthetic failure' } }, 'fixture'),
      );
    expect((await approveRequest(pending, reviewer, note)).check).toBe(true);
    expect(api).toHaveBeenCalledTimes(3);
  },
);
it('role grant request requires exact pending 201 receipt; normalizes typed UUID and expiry', async () => {
  const expiry = '2026-12-06T00:00:00.000Z';
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: requester })
    .mockResolvedValueOnce({ ...pending, grantExpiresAt: '2026-12-06T00:00:00Z' });
  const result = await requestRoleGrant(
    requester,
    target.toUpperCase(),
    'ADMIN',
    expiry,
    ` ${reason} `,
  );
  expect(result.approval?.status).toBe('PENDING');
  expect(result.success).toContain('Requested');
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', read],
    [
      '/api/v1/admin/approvals/role-grants',
      {
        method: 'POST',
        expectedStatus: 201,
        body: { targetUserId: target, role: 'ADMIN', expiresAt: expiry, justification: reason },
      },
    ],
  ]);
});
it('ban creation requires pending actor,target,reason receipt and does not claim ban', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: requester }).mockResolvedValueOnce(ban);
  const result = await requestBan(requester, target, ` ${reason} `);
  expect(result.approval?.status).toBe('PENDING');
  expect(result.success).toContain('Nothing changes');
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', read],
    [
      '/api/v1/admin/approvals/account-bans',
      { method: 'POST', expectedStatus: 201, body: { targetUserId: target, reason } },
    ],
  ]);
});
it.each([
  { ...ban, requesterId: other },
  { ...ban, targetUserId: other },
  { ...ban, justification: 'Other' },
  { ...ban, status: 'APPROVED' },
  { ...ban, executedAt: decidedAt },
  null,
])('does not claim inaccurate ban request %j', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce({ userId: requester }).mockResolvedValueOnce(raw);
  expect((await requestBan(requester, target, reason)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
});
it('malformed expiry/actor and missing Super Admin expiry never send creation', async () => {
  expect((await requestRoleGrant(requester, target, 'SUPER_ADMIN', '', reason)).error).toBeTruthy();
  expect(
    (await requestRoleGrant(requester, target, 'ADMIN', 'invalid', reason)).error,
  ).toBeTruthy();
  expect((await requestBan(requester, requester, reason)).error).toBeTruthy();
  expect(api).not.toHaveBeenCalled();
});
it('lost creation response locks for fresh read, not another request', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: requester })
    .mockRejectedValueOnce(Error('transport'));
  expect((await requestBan(requester, target, reason)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
});
