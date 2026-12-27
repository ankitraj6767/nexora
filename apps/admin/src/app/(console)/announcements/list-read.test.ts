import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { announcementFilters, checkedAnnouncements, readAnnouncementList } from './list-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = '00000000-0000-4000-8000-000000000003',
  actor = '00000000-0000-4000-8000-000000000001';
const target = { platforms: [], countries: [], locales: [] };
const row = {
  id,
  title: 'Synthetic title',
  body: 'Synthetic body excluded from list projection',
  severity: 'INFO',
  target,
  startsAt: '2026-12-27T00:00:00Z',
  status: 'ACTIVE',
  dismissible: true,
  createdBy: actor,
  createdAt: '2026-12-27T00:00:00.123456Z',
  updatedAt: '2026-12-27T00:00:00.123456Z',
  updatedBy: actor,
};
const page = { items: [row], nextCursor: null, totalCount: null };
beforeEach(() => vi.resetAllMocks());
it('projects only current bounded selected list fields, never body or actor', () => {
  expect(
    checkedAnnouncements(
      { ...page, items: [{ ...row, dismissals: null, privateFixture: 'omitted' }] },
      { status: 'ACTIVE' },
    ),
  ).toEqual({
    items: [
      {
        id,
        title: row.title,
        severity: row.severity,
        target,
        status: row.status,
        startsAt: row.startsAt,
        endsAt: undefined,
      },
    ],
    nextCursor: null,
  });
});
it('validates precise millisecond/UUID order, not independent sub-ms values', () => {
  const other = {
    ...row,
    id: '00000000-0000-4000-8000-000000000002',
    createdAt: '2026-12-27T00:00:00.123999Z',
    updatedAt: '2026-12-27T00:00:00.123999Z',
  };
  expect(checkedAnnouncements({ ...page, items: [row, other] }, {})).not.toBeNull();
  expect(checkedAnnouncements({ ...page, items: [other, row] }, {})).toBeNull();
});
it.each([
  { totalCount: 1 },
  { nextCursor: 'cursor_1' },
  { items: [row, row] },
  { items: [{ ...row, status: 'SCHEDULED' }] },
  { items: [{ ...row, createdAt: '2026-02-30T00:00:00Z' }] },
  { items: [{ ...row, updatedAt: '2026-12-26T00:00:00Z' }] },
  { items: [{ ...row, dismissals: 1 }] },
  { items: [{ ...row, target: { ...target, platforms: ['web', 'web'] } }] },
  { items: Array(51).fill(row) },
])('rejects malformed or unrelated native list %j', (delta) =>
  expect(
    checkedAnnouncements({ ...page, ...delta }, { status: 'ACTIVE', cursor: 'cursor_1' }),
  ).toBeNull(),
);
it('keeps valid empty continuation and rejects repeated/invalid supplied filters', () => {
  expect(announcementFilters({ status: '' })).toEqual({ status: undefined, cursor: undefined });
  expect(announcementFilters({ status: ['ACTIVE', 'ENDED'] })).toBeNull();
  expect(announcementFilters({ status: 'wrong' })).toBeNull();
  expect(announcementFilters({ cursor: '' })).toBeNull();
  expect(announcementFilters({ cursor: ['cursor_1'] })).toBeNull();
  expect(
    checkedAnnouncements(
      { items: [], nextCursor: 'next_2', totalCount: null },
      { cursor: 'cursor_1' },
    ),
  ).toEqual({ items: [], nextCursor: 'next_2' });
});
it('exact native read preserves denial and malformed outcomes without broadening', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(page)
    .mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'))
    .mockResolvedValueOnce({ ...page, items: [{ ...row, id: 'wrong' }] });
  expect((await readAnnouncementList({ status: 'ACTIVE', cursor: 'cursor_1' })).status).toBe('ok');
  expect((await readAnnouncementList({})).status).toBe('forbidden');
  expect((await readAnnouncementList({})).status).toBe('error');
  expect((await readAnnouncementList({ cursor: '' })).status).toBe('error');
  expect(api).toHaveBeenNthCalledWith(
    1,
    '/api/v1/admin/announcements?limit=50&status=ACTIVE&cursor=cursor_1',
    { expectedStatus: 200, cache: 'no-store' },
  );
  expect(api).toHaveBeenCalledTimes(3);
});
