import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedApprovalList, readApprovalList } from './approval-list-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const requester = '00000000-0000-4000-8000-000000000001';
const subject = '00000000-0000-4000-8000-000000000002';
const reviewer = '00000000-0000-4000-8000-000000000003';
const id = (n: number) => '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const at = '2026-12-27T12:00:00.123456Z',
  expires = '2026-12-28T12:00:00.123456Z';
const decided = '2026-12-27T13:00:00Z';
const row = {
  id: id(99),
  requesterId: requester,
  targetUserId: subject,
  action: 'ROLE_GRANT',
  scope: 'ROLE_GRANT:ADMIN',
  role: 'ADMIN',
  justification: 'Synthetic request',
  status: 'PENDING',
  createdAt: at,
  expiresAt: expires,
};
const page = (items: unknown[], nextCursor: string | null = null) => ({
  items,
  nextCursor,
  totalCount: null,
});
const filters = { status: 'PENDING', targetUserId: subject };
beforeEach(() => vi.clearAllMocks());
it('exact current selected pending metadata, no raw action payload or authority inference', () => {
  const result = checkedApprovalList(
    page([{ ...row, payload: { private: 'not shown' } }]),
    filters,
  );
  expect(result).toEqual({ items: [row], nextCursor: null });
  expect(result?.items[0]).not.toHaveProperty('payload');
});
it('terminal native independent approved receipt, rejected by target, cancelled by requester, expired without decision', () => {
  const approved = {
    ...row,
    status: 'APPROVED',
    deciderId: reviewer,
    decidedAt: decided,
    executedAt: decided,
    decisionNote: 'Synthetic approval',
  };
  expect(checkedApprovalList(page([approved]), { status: 'APPROVED' })).toEqual({
    items: [approved],
    nextCursor: null,
  });
  const rejected = {
    ...row,
    status: 'REJECTED',
    deciderId: subject,
    decidedAt: decided,
    decisionNote: 'Synthetic rejection',
  };
  expect(checkedApprovalList(page([rejected]), {})).not.toBeNull();
  expect(
    checkedApprovalList(
      page([
        { ...row, status: 'CANCELLED', decidedAt: decided, decisionNote: 'Synthetic cancellation' },
      ]),
      {},
    ),
  ).not.toBeNull();
  expect(checkedApprovalList(page([{ ...row, status: 'EXPIRED' }]), {})).not.toBeNull();
  for (const wrong of [
    { ...approved, deciderId: subject },
    { ...approved, deciderId: requester },
    { ...approved, executedAt: null },
    { ...approved, decidedAt: expires },
    { ...rejected, executedAt: decided },
    { ...rejected, decisionNote: '' },
  ])
    expect(checkedApprovalList(page([wrong]), {})).toBeNull();
});
it.each([
  { ...row, targetUserId: reviewer },
  { ...row, requesterId: subject },
  { ...row, role: 'USER' },
  { ...row, scope: 'ROLE_GRANT:SUPER_ADMIN' },
  { ...row, status: 'EXPIRED' },
  { ...row, createdAt: '2026-02-31T12:00:00Z' },
  { ...row, expiresAt: '2026-12-28T12:00:00.123457Z' },
  { ...row, decisionNote: 'unexpected' },
  { ...row, deciderId: reviewer },
])('rejects wrong selected or malformed current row %s', (raw) =>
  expect(checkedApprovalList(page([raw]), filters)).toBeNull(),
);
it('native ban and required expiring super admin metadata without action expansion', () => {
  const ban = { ...row, action: 'ACCOUNT_BAN', scope: 'ACCOUNT_BAN', role: null };
  expect(checkedApprovalList(page([ban]), filters)).not.toBeNull();
  expect(checkedApprovalList(page([{ ...ban, role: 'ADMIN' }]), filters)).toBeNull();
  const root = { ...row, role: 'SUPER_ADMIN', scope: 'ROLE_GRANT:SUPER_ADMIN' };
  expect(checkedApprovalList(page([root]), filters)).toBeNull();
  expect(
    checkedApprovalList(page([{ ...root, grantExpiresAt: '2026-12-30T12:00:00Z' }]), filters),
  ).not.toBeNull();
});
it('native milliseconds + UUID ties, duplicate pages/cursor and total rejected, genuine empty continuation preserved', () => {
  const older = {
    ...row,
    id: id(98),
    createdAt: '2026-12-27T12:00:00.123999Z',
    expiresAt: '2026-12-28T12:00:00.123999Z',
  };
  expect(checkedApprovalList(page([row, older]), filters)).not.toBeNull();
  expect(checkedApprovalList(page([older, row]), filters)).toBeNull();
  expect(checkedApprovalList(page([row, row]), filters)).toBeNull();
  expect(checkedApprovalList(page([], 'prior'), filters, 'prior')).toBeNull();
  expect(checkedApprovalList(page([], 'next'), filters, 'prior')).toEqual({
    items: [],
    nextCursor: 'next',
  });
  expect(checkedApprovalList({ ...page([]), totalCount: 100 }, filters)).toBeNull();
});
it('native200 current filter and cursor, invalid filters do not broaden', async () => {
  expect(await readApprovalList({ ...filters, status: 'ALL' })).toMatchObject({ status: 'error' });
  expect(await readApprovalList({ ...filters, targetUserId: 'wrong' })).toMatchObject({
    status: 'error',
  });
  expect(await readApprovalList(filters, 'bad!')).toMatchObject({ status: 'error' });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce(page([row], 'next'));
  expect(await readApprovalList(filters, 'prior')).toMatchObject({ status: 'ok' });
  const [path, opts] = vi.mocked(api).mock.calls[0] ?? [];
  const url = new URL(path ?? '', 'http://localhost');
  expect(url.pathname).toBe('/api/v1/admin/approvals');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    ...filters,
    limit: '50',
    cursor: 'prior',
  });
  expect(opts).toEqual({ expectedStatus: 200, cache: 'no-store' });
});
it('native403, transport, malformed receipt distinct from true empty', async () => {
  vi.mocked(api)
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'Denied'),
    )
    .mockRejectedValueOnce(new Error('synthetic'))
    .mockResolvedValueOnce({ items: [] })
    .mockResolvedValueOnce(page([]));
  expect(await readApprovalList(filters)).toEqual({ status: 'forbidden' });
  expect(await readApprovalList(filters)).toMatchObject({ status: 'error' });
  expect(await readApprovalList(filters)).toMatchObject({ status: 'error' });
  expect(await readApprovalList(filters)).toEqual({
    status: 'ok',
    data: { items: [], nextCursor: null },
  });
});
