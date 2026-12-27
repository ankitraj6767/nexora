import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  checkedCases,
  checkedPage,
  checkedQueues,
  checkedQueueTotals,
  checkedReasons,
  readQueueSection,
} from './queue-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const summary = { queueName: 'SEV_HIGH', depth: 3, overdue: 1, hourlyCeiling: 12 };
const row = {
  caseId: '00000000-0000-4000-8000-000000000001',
  queueName: 'SEV_HIGH',
  reason: 'SPAM',
  severity: 4,
  priorityScore: 33,
  escalated: false,
  status: 'OPEN',
  targetType: 'POST',
  targetId: '00000000-0000-4000-8000-000000000002',
  distinctReporters: 2,
  slaDeadline: '2026-12-26T12:00:00.000000002Z',
  overdue: true,
  createdAt: '2026-12-26T12:00:00.000000001Z',
};
const page = { items: [row], nextCursor: null, totalCount: null };
beforeEach(() => vi.clearAllMocks());
it('keeps a genuine empty scope distinct and returns only the confirmed counts', () => {
  expect(checkedQueues([])).toEqual([]);
  expect(checkedQueues([{ ...summary, otherStaffCount: 999 }])).toEqual([summary]);
});
it.each([
  { ...summary, depth: -1 },
  { ...summary, overdue: 4 },
  { ...summary, hourlyCeiling: 0 },
  { ...summary, queueName: 'UNKNOWN' },
])('rejects impossible queue summary', (bad) => {
  expect(checkedQueues([bad])).toBeNull();
});
it('rejects duplicate queue names', () => expect(checkedQueues([summary, summary])).toBeNull());
it('accepts selected open/reopened native rows, including escalated by note with false flag', () => {
  expect(
    checkedPage(page, 'SEV_HIGH', {
      severity: '4',
      reason: 'spam',
      target: 'POST',
      only: 'ESCALATED',
    }),
  ).toMatchObject({ items: [{ caseId: row.caseId, escalated: false }] });
  expect(
    checkedPage({ ...page, items: [{ ...row, status: 'REOPENED' }] }, 'SEV_HIGH', {}),
  ).not.toBeNull();
});
it.each([
  { ...row, queueName: 'SEV_LOW' },
  { ...row, status: 'IN_REVIEW' },
  { ...row, caseId: 'wrong' },
  { ...row, distinctReporters: -1 },
  { ...row, targetId: null },
  { ...row, escalated: 'false' },
  { ...row, slaDeadline: '2026-12-26T12:00:00.000000000Z' },
])('rejects invalid current selected row', (bad) => {
  expect(checkedPage({ ...page, items: [bad] }, 'SEV_HIGH', {})).toBeNull();
});
it('checks visible filters and preserves empty continuation', () => {
  expect(checkedPage(page, 'SEV_HIGH', { severity: '5' })).toBeNull();
  expect(checkedPage(page, 'SEV_HIGH', { target: 'COMMENT' })).toBeNull();
  expect(checkedPage(page, 'SEV_HIGH', { reason: 'HATE_SPEECH' })).toBeNull();
  expect(checkedPage({ ...page, items: [], nextCursor: 'next_123' }, 'SEV_HIGH', {})).toEqual({
    items: [],
    nextCursor: 'next_123',
  });
  expect(checkedPage({ ...page, nextCursor: 'next_123' }, 'SEV_HIGH', {}, 'next_123')).toBeNull();
});
it('only accepts current assigned status and handles legacy no target without a fake type', () => {
  expect(checkedCases([row])).toBeNull();
  expect(
    checkedCases([{ ...row, status: 'IN_REVIEW', targetType: null, targetId: null }]),
  ).toMatchObject([{ targetType: null }]);
});
it('does not accept a malformed or partially loaded reason catalogue', () => {
  expect(checkedReasons([])).toBeNull();
  expect(checkedReasons([{ reason: 'SPAM', isCatchAll: false }])).toBeNull();
});
it('uses exact native 200 and makes malformed receipts unavailable rather than empty', async () => {
  vi.mocked(api).mockResolvedValueOnce({ fake: [] });
  expect(await readQueueSection('/api/v1/moderation/queues', checkedQueues)).toMatchObject({
    status: 'error',
  });
  expect(api).toHaveBeenCalledWith('/api/v1/moderation/queues', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  vi.mocked(api).mockResolvedValueOnce([]);
  expect(await readQueueSection('/api/v1/moderation/queues', checkedQueues)).toEqual({
    status: 'ok',
    data: [],
  });
});
it('preserves native permission and transport errors', async () => {
  vi.mocked(api).mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'));
  expect(await readQueueSection('/api/v1/moderation/queues', checkedQueues)).toEqual({
    status: 'forbidden',
  });
  vi.mocked(api).mockRejectedValueOnce(new Error('unavailable'));
  expect(await readQueueSection('/api/v1/moderation/queues', checkedQueues)).toMatchObject({
    status: 'error',
  });
});

it('sums only validated current queue rows and distinguishes real zero from overflow', () => {
  expect(checkedQueueTotals([])).toEqual({ rows: [], openCases: 0, overdueCases: 0 });
  const other = { ...summary, queueName: 'SEV_LOW', depth: 5, overdue: 2 };
  expect(checkedQueueTotals([summary, other])).toEqual({
    rows: [summary, other],
    openCases: 8,
    overdueCases: 3,
  });
  expect(checkedQueueTotals([summary, { ...other, depth: Number.MAX_SAFE_INTEGER }])).toBeNull();
  expect(checkedQueueTotals([summary, { ...other, overdue: 6 }])).toBeNull();
});
