import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedSelectedReport, readSelectedReport } from './detail-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = '00000000-0000-4000-8000-000000000003',
  actor = '00000000-0000-4000-8000-000000000001';
const periodStart = '2026-11-01',
  periodEnd = '2026-11-30',
  generatedAt = '2026-12-27T00:00:00Z';
const body = {
  periodStart,
  periodEnd,
  suppressionThreshold: 10,
  reports: { total: '<10', breakdown: {} },
  cases: { total: '<10', breakdown: {} },
  decisions: { total: '<10', reversed: '<10', byAction: {}, byReason: {} },
  appeals: { filed: '<10', decided: '<10', overturned: '<10', byOutcome: {} },
  timeToDecision: { decidedCases: '<10', medianSeconds: null },
  geoRestrictions: { total: '<10', fromLegalNotices: '<10' },
};
const report = {
  id,
  periodStart,
  periodEnd,
  status: 'DRAFT',
  generatedAt,
  generatedBy: actor,
  suppressionThreshold: 10,
  body,
};
beforeEach(() => vi.resetAllMocks());
it('confirms exact selected authorized draft snapshot and keeps suppression', () => {
  expect(checkedSelectedReport(report, id)).toEqual({
    ...report,
    publishedAt: undefined,
    publishedBy: undefined,
  });
});
it('publishes no control receipt for wrong target or unsuppressed body', () => {
  expect(checkedSelectedReport({ ...report, id: actor }, id)).toBeNull();
  expect(
    checkedSelectedReport(
      { ...report, body: { ...body, reports: { total: 2, breakdown: {} } } },
      id,
    ),
  ).toBeNull();
  expect(checkedSelectedReport({ ...report, suppressionThreshold: 3 }, id)).toBeNull();
});
it('checks exact full published metadata and chronology', () => {
  expect(
    checkedSelectedReport(
      { ...report, status: 'PUBLISHED', publishedAt: generatedAt, publishedBy: actor },
      id,
    )?.status,
  ).toBe('PUBLISHED');
  expect(
    checkedSelectedReport(
      { ...report, status: 'PUBLISHED', publishedAt: '2026-12-26T00:00:00Z', publishedBy: actor },
      id,
    ),
  ).toBeNull();
});
it('native exact200 route, denied/not found/invalid distinct and no request for bad id', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(report)
    .mockResolvedValueOnce({ ...report, id: actor })
    .mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'))
    .mockRejectedValueOnce(new ApiError(404, undefined, 'Missing'));
  expect((await readSelectedReport(id)).status).toBe('ok');
  expect((await readSelectedReport(id)).status).toBe('error');
  expect((await readSelectedReport(id)).status).toBe('forbidden');
  expect((await readSelectedReport(id)).status).toBe('not-found');
  expect((await readSelectedReport('invalid')).status).toBe('error');
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/admin/transparency-reports/' + id, {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(api).toHaveBeenCalledTimes(4);
});
