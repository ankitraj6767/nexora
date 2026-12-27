import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedReportList, readReportList, reportCursor } from './list-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = '00000000-0000-4000-8000-000000000003';
const row = {
  id,
  periodStart: '2026-11-01',
  periodEnd: '2026-11-30',
  status: 'DRAFT',
  generatedAt: '2026-12-27T00:00:00.123456Z',
  publishedAt: null,
};
const page = { items: [row], nextCursor: null, totalCount: null };
beforeEach(() => vi.resetAllMocks());
it('projects only native summary without body or staff actor', () => {
  expect(
    checkedReportList({
      ...page,
      items: [{ ...row, body: { synthetic: 'withheld' }, generatedBy: 'synthetic' }],
    }),
  ).toEqual({ items: [row], nextCursor: null });
});
it('accepts exact published metadata, including native same instant', () => {
  const published = { ...row, status: 'PUBLISHED', publishedAt: row.generatedAt };
  expect(checkedReportList({ ...page, items: [published] })).toEqual({
    items: [published],
    nextCursor: null,
  });
});
it('native timestamp/UUID descending order uses full instants', () => {
  const other = {
    ...row,
    id: '00000000-0000-4000-8000-000000000002',
    generatedAt: '2026-12-27T00:00:00.123455Z',
  };
  expect(checkedReportList({ ...page, items: [row, other] })).not.toBeNull();
  expect(checkedReportList({ ...page, items: [other, row] })).toBeNull();
});
it.each([
  { totalCount: 1 },
  { nextCursor: 'cursor_1' },
  { items: [row, row] },
  { items: [{ ...row, periodEnd: '2026-02-30' }] },
  { items: [{ ...row, periodEnd: '2026-12-27' }] },
  { items: [{ ...row, periodStart: '2024-01-01' }] },
  { items: [{ ...row, status: 'PUBLISHED' }] },
  { items: [{ ...row, publishedAt: row.generatedAt }] },
  { items: [{ ...row, status: 'PUBLISHED', publishedAt: '2026-12-26T00:00:00Z' }] },
  { items: Array(51).fill(row) },
])('rejects inconsistent native metadata %j', (delta) =>
  expect(checkedReportList({ ...page, ...delta }, 'cursor_1')).toBeNull(),
);
it('valid empty continuation and invalid explicit selections remain distinct', () => {
  expect(reportCursor(undefined)).toBeUndefined();
  expect(reportCursor('')).toBeNull();
  expect(reportCursor(['cursor_1'])).toBeNull();
  expect(
    checkedReportList({ items: [], nextCursor: 'next_2', totalCount: null }, 'cursor_1'),
  ).toEqual({ items: [], nextCursor: 'next_2' });
});
it('native receipt is exact; denial/malformed and invalid cursor do not imply empty', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(page)
    .mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'))
    .mockResolvedValueOnce({ ...page, items: [{ ...row, id: 'wrong' }] });
  expect((await readReportList('cursor_1')).status).toBe('ok');
  expect((await readReportList()).status).toBe('forbidden');
  expect((await readReportList()).status).toBe('error');
  expect((await readReportList(null)).status).toBe('error');
  expect(api).toHaveBeenNthCalledWith(
    1,
    '/api/v1/admin/transparency-reports?limit=50&cursor=cursor_1',
    { expectedStatus: 200, cache: 'no-store' },
  );
  expect(api).toHaveBeenCalledTimes(3);
});
