import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedModerationAudit, readModerationAudit } from './moderation-audit-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const reviewer = '00000000-0000-4000-8000-000000000001';
const subject = '00000000-0000-4000-8000-000000000002';
const at = '2026-12-27T12:00:00.123456789Z';
const id = (n: number) => '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const filters = { action: 'moderation.decision.created', targetUserId: subject, actorId: reviewer };
const row = {
  id: id(99),
  occurredAt: at,
  actorId: reviewer,
  actorRoles: ['MODERATOR'],
  actorType: 'STAFF',
  action: filters.action,
  outcome: 'ALLOWED',
  targetUserId: subject,
  targetType: 'MODERATION_CASE',
  targetId: id(100),
  justification: 'Synthetic reason',
  afterState: { rule: 'synthetic', confirmed: false },
  beforeState: { private: 'not projected' },
  requestId: 'synthetic trace',
};
beforeEach(() => vi.clearAllMocks());
it('selects only authorized displayed metadata; uses actual tuple, not lookahead row', () => {
  const rows = Array.from({ length: 51 }, (_, i) => ({ ...row, id: id(99 - i) }));
  const page = checkedModerationAudit(rows, filters);
  expect(page?.items).toHaveLength(50);
  expect(page?.nextBoundary).toEqual({ before: at, beforeId: id(50) });
  expect(page?.items[0]).toMatchObject({
    id: id(99),
    afterState: row.afterState,
    outcome: 'ALLOWED',
  });
  expect(page?.items[0]).not.toHaveProperty('beforeState');
  expect(page?.items[0]).not.toHaveProperty('requestId');
  expect(
    checkedModerationAudit([rows[50]], { ...filters, before: at, beforeId: id(50) }),
  ).toMatchObject({ items: [{ id: id(49) }], nextBoundary: null });
  expect(
    checkedModerationAudit([rows[49]], { ...filters, before: at, beforeId: id(50) }),
  ).toBeNull();
  expect(checkedModerationAudit([rows[50]], { ...filters, before: at })).toBeNull();
  expect(
    checkedModerationAudit([{ ...row, occurredAt: '2026-12-27T12:00:00.123456788Z' }], {
      ...filters,
      before: at,
    }),
  ).not.toBeNull();
});
it.each([
  { ...row, actorId: subject },
  { ...row, targetUserId: reviewer },
  { ...row, action: 'unrelated' },
  { ...row, outcome: 'UNKNOWN' },
  { ...row, actorType: 'UNKNOWN' },
  { ...row, actorRoles: ['MODERATOR', 'MODERATOR'] },
  { ...row, targetId: 'bad' },
  { ...row, occurredAt: '2026-02-31T12:00:00Z' },
  { ...row, afterState: [] },
])('rejects mismatched or malformed native row %s', (raw) => {
  expect(checkedModerationAudit([raw], filters)).toBeNull();
});
it('requires strict descending unique tuple and genuine bounded native page', () => {
  expect(checkedModerationAudit([row, row], filters)).toBeNull();
  expect(checkedModerationAudit([{ ...row, id: id(98) }, row], filters)).toBeNull();
  expect(
    checkedModerationAudit(
      Array.from({ length: 52 }, (_, i) => ({ ...row, id: id(99 - i) })),
      filters,
    ),
  ).toBeNull();
  expect(checkedModerationAudit([], filters)).toEqual({ items: [], nextBoundary: null });
});
it('exact native200 explicit selected paired GET; invalid local filter never broadens', async () => {
  for (const f of [
    { ...filters, beforeId: id(100) },
    { ...filters, action: 'unknown' },
    { ...filters, actorId: 'bad' },
    { ...filters, before: 'bad' },
  ])
    expect(await readModerationAudit(f)).toMatchObject({ status: 'error' });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce([row]);
  expect(await readModerationAudit({ ...filters, before: at, beforeId: id(100) })).toMatchObject({
    status: 'ok',
  });
  const [path, opts] = vi.mocked(api).mock.calls[0] ?? [];
  const url = new URL(path ?? '', 'http://localhost');
  expect(url.pathname).toBe('/api/v1/admin/audit');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    ...filters,
    before: at,
    beforeId: id(100),
    limit: '51',
  });
  expect(opts).toEqual({ expectedStatus: 200, cache: 'no-store' });
});
it('native denial, transport and malformed receipts never become a successful empty response', async () => {
  vi.mocked(api)
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'Denied'),
    )
    .mockRejectedValueOnce(new Error('synthetic outage'))
    .mockResolvedValueOnce({ items: [] })
    .mockResolvedValueOnce([]);
  expect(await readModerationAudit(filters)).toEqual({ status: 'forbidden' });
  expect(await readModerationAudit(filters)).toMatchObject({ status: 'error' });
  expect(await readModerationAudit(filters)).toMatchObject({ status: 'error' });
  expect(await readModerationAudit(filters)).toEqual({
    status: 'ok',
    data: { items: [], nextBoundary: null },
  });
});
