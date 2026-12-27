import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { incidentFilters, checkedIncidents, readIncidents } from './list-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = '00000000-0000-4000-8000-000000000003',
  actor = '00000000-0000-4000-8000-000000000001';
const row = {
  id,
  title: 'Synthetic incident',
  severity: 'SEV3',
  status: 'OPEN',
  startedAt: '2026-12-27T00:00:00.123456Z',
  createdAt: '2026-12-27T00:00:01Z',
  updatedAt: '2026-12-27T00:00:01Z',
  createdBy: actor,
  updatedBy: actor,
  summary: 'Synthetic summary excluded from list projection',
};
const page = { items: [row], nextCursor: null, totalCount: null };
beforeEach(() => vi.resetAllMocks());
it('projects only exact native metadata, normalizes omitted resolution/runbook and excludes summary/actors', () => {
  expect(
    checkedIncidents(
      { ...page, items: [{ ...row, privateFixture: 'omitted' }] },
      { status: 'UNRESOLVED' },
    ),
  ).toEqual({
    items: [
      {
        id,
        title: row.title,
        severity: row.severity,
        status: row.status,
        startedAt: row.startedAt,
        resolvedAt: null,
        runbookId: null,
      },
    ],
    nextCursor: null,
  });
});
it('UNRESOLVED includes native mitigated but not resolved', () => {
  const mitigated = { ...row, status: 'MITIGATED', mitigatedAt: '2026-12-27T00:00:01Z' };
  const resolved = { ...mitigated, status: 'RESOLVED', resolvedAt: '2026-12-27T00:00:02Z' };
  expect(
    checkedIncidents({ ...page, items: [mitigated] }, { status: 'UNRESOLVED' }),
  ).not.toBeNull();
  expect(checkedIncidents({ ...page, items: [resolved] }, { status: 'UNRESOLVED' })).toBeNull();
  expect(checkedIncidents({ ...page, items: [resolved] }, { status: 'RESOLVED' })).not.toBeNull();
});
it('matches native newest start millisecond/UUID order', () => {
  const other = {
    ...row,
    id: '00000000-0000-4000-8000-000000000002',
    startedAt: '2026-12-27T00:00:00.123999Z',
  };
  expect(checkedIncidents({ ...page, items: [row, other] }, {})).not.toBeNull();
  expect(checkedIncidents({ ...page, items: [other, row] }, {})).toBeNull();
});
it.each([
  { totalCount: 1 },
  { nextCursor: 'cursor_1' },
  { items: [row, row] },
  { items: [{ ...row, status: 'MITIGATED' }] },
  { items: [{ ...row, startedAt: '2026-02-30T00:00:00Z' }] },
  { items: [{ ...row, updatedAt: '2026-12-26T00:00:00Z' }] },
  { items: [{ ...row, runbookId: 'invalid' }] },
  { items: Array(51).fill(row) },
])('rejects inconsistent history %j', (delta) =>
  expect(
    checkedIncidents({ ...page, ...delta }, { status: 'OPEN', cursor: 'cursor_1' }),
  ).toBeNull(),
);
it('valid empty continuation and explicit supported filters', () => {
  expect(incidentFilters({ status: 'UNRESOLVED' })).toEqual({
    status: 'UNRESOLVED',
    cursor: undefined,
  });
  expect(incidentFilters({ status: '' })).toEqual({ status: undefined, cursor: undefined });
  expect(incidentFilters({ status: ['OPEN', 'RESOLVED'] })).toBeNull();
  expect(incidentFilters({ status: 'UNKNOWN' })).toBeNull();
  expect(incidentFilters({ cursor: '' })).toBeNull();
  expect(
    checkedIncidents({ items: [], nextCursor: 'next_2', totalCount: null }, { cursor: 'cursor_1' }),
  ).toEqual({ items: [], nextCursor: 'next_2' });
});
it('exact native reads preserve denial/unavailable without broadening', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(page)
    .mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'))
    .mockResolvedValueOnce({ ...page, items: [{ ...row, id: 'wrong' }] });
  expect((await readIncidents({ status: 'UNRESOLVED', cursor: 'cursor_1' })).status).toBe('ok');
  expect((await readIncidents({})).status).toBe('forbidden');
  expect((await readIncidents({})).status).toBe('error');
  expect((await readIncidents({ cursor: '' })).status).toBe('error');
  expect(api).toHaveBeenNthCalledWith(
    1,
    '/api/v1/admin/incidents?limit=50&status=UNRESOLVED&cursor=cursor_1',
    { expectedStatus: 200, cache: 'no-store' },
  );
  expect(api).toHaveBeenCalledTimes(3);
});
