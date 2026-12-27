import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  checkedDeadLetterSummary,
  checkedDeadLetterList,
  readDeadLetterSummary,
  readDeadLetterList,
} from './dead-letter-list-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = (n: number) => '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const row = {
  id: id(99),
  originalEventId: id(1),
  aggregateId: id(2),
  eventType: 'synthetic.Event',
  aggregateType: 'Synthetic',
  consumerName: 'example',
  attempts: 3,
  error: 'Synthetic error',
  createdAt: '2026-12-27T12:00:00.123456Z',
};
const filters = { status: 'UNRESOLVED', eventType: row.eventType, consumer: row.consumerName };
const page = (items: unknown[], nextCursor: string | null = null) => ({
  items,
  nextCursor,
  totalCount: null,
});
const summary = {
  unresolved: 5,
  oldestCreatedAt: row.createdAt,
  breakdown: [
    { eventType: row.eventType, consumerName: row.consumerName, count: 4 },
    { eventType: row.eventType, consumerName: null, count: 3 },
  ],
  entries: [{ ...row, payload: 'not shown' }],
  note: 'Synthetic note',
};
beforeEach(() => vi.clearAllMocks());
it('global separate native count/oldest/group samples, no inferred atomic sum or unused entries', () => {
  const checked = checkedDeadLetterSummary(summary);
  expect(checked).toEqual({
    unresolved: 5,
    oldestCreatedAt: row.createdAt,
    breakdown: [
      { eventType: row.eventType, consumerName: row.consumerName, count: 4 },
      { eventType: row.eventType, count: 3 },
    ],
    note: 'Synthetic note',
  });
  expect(checked).not.toHaveProperty('entries');
  expect(
    checkedDeadLetterSummary({ unresolved: 0, oldestCreatedAt: null, breakdown: [], entries: [] }),
  ).toEqual({ unresolved: 0, breakdown: [] });
});
it.each([
  { ...summary, unresolved: -1 },
  { ...summary, unresolved: Number.MAX_SAFE_INTEGER + 1 },
  { ...summary, oldestCreatedAt: 'bad' },
  { ...summary, breakdown: [{ eventType: row.eventType, count: 0 }] },
  {
    ...summary,
    breakdown: [
      { eventType: row.eventType, count: 2 },
      { eventType: row.eventType, count: 1 },
    ],
  },
  { ...summary, breakdown: [...summary.breakdown].reverse() },
])('rejects malformed native aggregate %s', (raw) =>
  expect(checkedDeadLetterSummary(raw)).toBeNull(),
);
it('current selected unresolved metadata only; reopened note remains valid and no payload', () => {
  const reopened = { ...row, resolutionNote: 'Reopened: failed again. Previously: synthetic' };
  const checked = checkedDeadLetterList(page([{ ...reopened, payload: 'not shown' }]), filters);
  expect(checked).toEqual({ items: [reopened], nextCursor: null });
  expect(checked?.items[0]).not.toHaveProperty('payload');
  const resolved = {
    ...row,
    resolvedAt: '2026-12-27T12:10:00Z',
    resolvedBy: id(4),
    resolutionNote: 'Synthetic resolution',
  };
  expect(checkedDeadLetterList(page([resolved]), { status: 'ALL' })).not.toBeNull();
  expect(checkedDeadLetterList(page([resolved]), { status: 'RESOLVED' })).not.toBeNull();
  expect(checkedDeadLetterList(page([resolved]), filters)).toBeNull();
  expect(checkedDeadLetterList(page([row]), { status: 'RESOLVED' })).toBeNull();
});
it.each([
  { ...row, id: 'bad' },
  { ...row, eventType: 'different' },
  { ...row, consumerName: null },
  { ...row, attempts: -1 },
  { ...row, attempts: 32768 },
  { ...row, createdAt: '2026-02-31T12:00:00Z' },
  { ...row, resolvedBy: id(3) },
  { ...row, error: 12 },
])('rejects wrong selected metadata %s', (raw) =>
  expect(checkedDeadLetterList(page([raw]), filters)).toBeNull(),
);
it('native milliseconds then UUID order, no duplicate/total/cyclic cursor; empty continuation retained', () => {
  const older = { ...row, id: id(98), createdAt: '2026-12-27T12:00:00.123999Z' };
  expect(checkedDeadLetterList(page([row, older]), filters)).not.toBeNull();
  expect(checkedDeadLetterList(page([older, row]), filters)).toBeNull();
  expect(checkedDeadLetterList(page([row, row]), filters)).toBeNull();
  expect(checkedDeadLetterList(page([], 'next'), filters, 'prior')).toEqual({
    items: [],
    nextCursor: 'next',
  });
  expect(checkedDeadLetterList(page([], 'prior'), filters, 'prior')).toBeNull();
  expect(checkedDeadLetterList({ ...page([]), totalCount: 42 }, filters)).toBeNull();
});
it('exact summary always global and independent exact list current filter; invalid local filter does not broaden', async () => {
  expect(await readDeadLetterList({ ...filters, status: 'UNKNOWN' })).toMatchObject({
    status: 'error',
  });
  expect(await readDeadLetterList({ ...filters, consumer: ' ' })).toMatchObject({
    status: 'error',
  });
  expect(await readDeadLetterList(filters, 'bad!')).toMatchObject({ status: 'error' });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api)
    .mockResolvedValueOnce(summary)
    .mockResolvedValueOnce(page([row], 'next'));
  expect(await readDeadLetterSummary()).toMatchObject({ status: 'ok' });
  expect(await readDeadLetterList(filters, 'prior')).toMatchObject({ status: 'ok' });
  expect(vi.mocked(api).mock.calls[0]).toEqual([
    '/api/v1/admin/dead-letters/summary',
    { expectedStatus: 200, cache: 'no-store' },
  ]);
  const [path, opts] = vi.mocked(api).mock.calls[1] ?? [];
  const url = new URL(path ?? '', 'http://localhost');
  expect(url.pathname).toBe('/api/v1/admin/dead-letters');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    ...filters,
    cursor: 'prior',
    limit: '50',
  });
  expect(opts).toEqual({ expectedStatus: 200, cache: 'no-store' });
});
it('native403, transport and malformed distinct from true empty list', async () => {
  vi.mocked(api)
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'Denied'),
    )
    .mockRejectedValueOnce(new Error('Synthetic unavailable'))
    .mockResolvedValueOnce({ items: [] })
    .mockResolvedValueOnce(page([]));
  expect(await readDeadLetterSummary()).toEqual({ status: 'forbidden' });
  expect(await readDeadLetterList(filters)).toMatchObject({ status: 'error' });
  expect(await readDeadLetterList(filters)).toMatchObject({ status: 'error' });
  expect(await readDeadLetterList(filters)).toEqual({
    status: 'ok',
    data: { items: [], nextCursor: null },
  });
});
