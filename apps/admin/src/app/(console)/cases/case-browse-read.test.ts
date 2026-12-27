import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedCaseBrowse, readCaseBrowse } from './case-browse-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = (n: number) => '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const at = '2026-12-27T12:00:00.123456Z';
const row = {
  caseId: id(99),
  reason: 'SPAM',
  severity: 2,
  queueName: 'SEV_STANDARD',
  priorityScore: 35,
  escalated: false,
  status: 'OPEN',
  targetType: 'POST',
  targetId: id(2),
  distinctReporters: 1,
  createdAt: at,
  slaDeadline: '2026-12-28T12:00:00Z',
  overdue: false,
};
const filters = {
  status: 'OPEN',
  reason: 'SPAM',
  targetType: 'POST',
  targetId: row.targetId,
  subjectUserId: id(3),
};
const page = (items: unknown[], nextCursor: string | null = null) => ({
  items,
  nextCursor,
  totalCount: null,
});
beforeEach(() => vi.clearAllMocks());
it('exact native authorized metadata without target/reporter/subject identifiers or evidence, no invented authority', () => {
  const result = checkedCaseBrowse(
    page([
      { ...row, reporterId: id(4), subjectUserId: id(3), detail: 'not shown', assignedToYou: true },
    ]),
    filters,
  );
  expect(result?.items[0]).toMatchObject({
    caseId: row.caseId,
    reason: row.reason,
    targetType: row.targetType,
    status: row.status,
  });
  for (const key of [
    'targetId',
    'subjectUserId',
    'reporterId',
    'detail',
    'assignedToYou',
    'priorityScore',
  ])
    expect(result?.items[0]).not.toHaveProperty(key);
});
it('native legacy null target and historical conversation metadata remain readable but no target link', () => {
  expect(
    checkedCaseBrowse(page([{ ...row, targetType: null, targetId: null }]), {})?.items[0],
  ).toMatchObject({ targetType: null });
  expect(
    checkedCaseBrowse(page([{ ...row, targetType: 'CONVERSATION' }]), {})?.items[0],
  ).toMatchObject({ targetType: 'CONVERSATION' });
  expect(
    checkedCaseBrowse(page([{ ...row, targetType: null, targetId: row.targetId }]), {}),
  ).toBeNull();
});
it.each([
  { ...row, caseId: 'bad' },
  { ...row, targetId: id(8) },
  { ...row, targetType: 'COMMUNITY' },
  { ...row, status: 'CLOSED' },
  { ...row, reason: 'OTHER' },
  { ...row, severity: 6 },
  { ...row, priorityScore: 101 },
  { ...row, createdAt: '2026-02-31T12:00:00Z' },
  { ...row, distinctReporters: -1 },
])('refuses mismatched native visible case metadata %s', (raw) =>
  expect(checkedCaseBrowse(page([raw]), filters)).toBeNull(),
);
it('native full precision descending tuple order, unique bounded list and genuine empty continuation', () => {
  const older = { ...row, caseId: id(98), createdAt: '2026-12-27T12:00:00.123455Z' };
  expect(checkedCaseBrowse(page([row, older]), filters)).not.toBeNull();
  expect(checkedCaseBrowse(page([older, row]), filters)).toBeNull();
  expect(checkedCaseBrowse(page([row, row]), filters)).toBeNull();
  expect(checkedCaseBrowse(page([], 'next'), filters, 'prior')).toEqual({
    items: [],
    nextCursor: 'next',
  });
  expect(checkedCaseBrowse(page([], 'prior'), filters, 'prior')).toBeNull();
  expect(checkedCaseBrowse({ ...page([]), totalCount: 999 }, filters)).toBeNull();
});
it('exact native signed actor/filter query, target id requires type, invalid local filters never broadens', async () => {
  expect(await readCaseBrowse({ targetId: row.targetId })).toMatchObject({ status: 'error' });
  expect(await readCaseBrowse({ ...filters, status: 'WRONG' })).toMatchObject({ status: 'error' });
  expect(await readCaseBrowse({ ...filters, subjectUserId: 'bad' })).toMatchObject({
    status: 'error',
  });
  expect(await readCaseBrowse(filters, 'bad!')).toMatchObject({ status: 'error' });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce(page([row], 'next'));
  expect(await readCaseBrowse(filters, 'prior')).toMatchObject({ status: 'ok' });
  const [path, opts] = vi.mocked(api).mock.calls[0] ?? [];
  const url = new URL(path ?? '', 'http://localhost');
  expect(url.pathname).toBe('/api/v1/moderation/cases');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    ...filters,
    limit: '50',
    cursor: 'prior',
  });
  expect(opts).toEqual({ expectedStatus: 200, cache: 'no-store' });
});
it('native403, failed read and malformed page distinct from genuine empty', async () => {
  vi.mocked(api)
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'Denied'),
    )
    .mockRejectedValueOnce(new Error('Synthetic outage'))
    .mockResolvedValueOnce({ items: [] })
    .mockResolvedValueOnce(page([]));
  expect(await readCaseBrowse(filters)).toEqual({ status: 'forbidden' });
  expect(await readCaseBrowse(filters)).toMatchObject({ status: 'error' });
  expect(await readCaseBrowse(filters)).toMatchObject({ status: 'error' });
  expect(await readCaseBrowse(filters)).toEqual({
    status: 'ok',
    data: { items: [], nextCursor: null },
  });
});
it('selected target uses existing native 25-row bound and cursor instead of general browser limit', async () => {
  const target = { targetType: 'POST', targetId: row.targetId };
  const rows = Array.from({ length: 26 }, (_, i) => ({ ...row, caseId: id(99 - i) }));
  expect(checkedCaseBrowse(page(rows), target, undefined, 25)).toBeNull();
  expect(checkedCaseBrowse(page(rows), target)).not.toBeNull();
  expect(
    await readCaseBrowse({ targetType: 'MEDIA', targetId: row.targetId }, undefined, 25),
  ).toMatchObject({ status: 'error' });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce(page([row], 'next'));
  expect(await readCaseBrowse(target, 'prior', 25)).toMatchObject({ status: 'ok' });
  const [path, opts] = vi.mocked(api).mock.calls[0] ?? [];
  const url = new URL(path ?? '', 'http://localhost');
  expect(Object.fromEntries(url.searchParams)).toEqual({ ...target, limit: '25', cursor: 'prior' });
  expect(opts).toEqual({ expectedStatus: 200, cache: 'no-store' });
});
