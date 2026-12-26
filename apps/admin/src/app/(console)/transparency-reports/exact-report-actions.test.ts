import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import type { TransparencyReport, TransparencyReportBody } from '@/lib/types';
import { generateReport, publishReport, readReport } from './actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = '00000000-0000-4000-8000-000000000001',
  actor = '00000000-0000-4000-8000-000000000002',
  other = '00000000-0000-4000-8000-000000000003';
const start = '2026-11-01',
  end = '2026-11-30',
  now = '2026-12-25T12:00:00Z';
const path = '/api/v1/admin/transparency-reports',
  publicPath = `/api/v1/transparency/reports/${id}`;
const read = { method: 'GET', cache: 'no-store', expectedStatus: 200 };
const body: TransparencyReportBody = {
  periodStart: start,
  periodEnd: end,
  suppressionThreshold: 10,
  reports: { total: '<10', breakdown: { SPAM: '<10' } },
  cases: { total: 20, breakdown: { USER_REPORT: 20 } },
  decisions: {
    total: '<10',
    byAction: { NO_ACTION: '<10' },
    byReason: { SPAM: '<10' },
    reversed: '<10',
  },
  appeals: { filed: '<10', decided: '<10', overturned: '<10', byOutcome: { UPHELD: '<10' } },
  timeToDecision: { decidedCases: '<10', medianSeconds: null },
  geoRestrictions: { total: '<10', fromLegalNotices: '<10' },
};
const draft: TransparencyReport = {
  id,
  periodStart: start,
  periodEnd: end,
  status: 'DRAFT',
  generatedBy: actor,
  generatedAt: now,
  suppressionThreshold: 10,
  body,
};
const published: TransparencyReport = {
  ...draft,
  status: 'PUBLISHED',
  publishedBy: actor,
  publishedAt: now,
};
const publiclyReadable = {
  id,
  periodStart: start,
  periodEnd: end,
  publishedAt: now,
  suppressionThreshold: 10,
  body,
};
beforeEach(() => vi.resetAllMocks());
it('generate exact 201 draft matches current actor, exact period, suppression and complete snapshot', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: actor }).mockResolvedValueOnce(draft);
  const result = await generateReport(start, end);
  expect(result.report).toEqual({ ...draft, publishedBy: undefined, publishedAt: undefined });
  expect(result.success).toContain('not public');
  expect(api).toHaveBeenNthCalledWith(2, path, {
    method: 'POST',
    expectedStatus: 201,
    body: { periodStart: start, periodEnd: end },
  });
});
it.each([
  { ...draft, id: 'not-uuid' },
  { ...draft, generatedBy: other },
  { ...draft, periodEnd: '2026-11-29' },
  { ...draft, status: 'PUBLISHED', publishedBy: actor, publishedAt: now },
  { ...draft, suppressionThreshold: 5 },
  { ...draft, body: { ...body, suppressionThreshold: 9 } },
  { ...draft, body: { ...body, periodEnd: '2026-11-29' } },
  { ...draft, body: { ...body, reports: { total: 2, breakdown: { SPAM: 2 } } } },
  { ...draft, body: { ...body, decisions: { ...body.decisions, total: 1 } } },
  { ...draft, body: { ...body, timeToDecision: { decidedCases: '<10', medianSeconds: 3 } } },
  { ...draft, body: { ...body, appeals: undefined } },
  null,
])('wrong or unsuppressed draft receipt never success/retry %j', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce({ userId: actor }).mockResolvedValueOnce(raw);
  const result = await generateReport(start, end);
  expect(result.check).toBe(true);
  expect(result.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(2);
});
it('native period validation remains visible without another generation', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: actor })
    .mockRejectedValueOnce(
      new ApiError(
        400,
        {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Rejected',
            details: [
              {
                field: 'periodEnd',
                code: 'NOT_COMPLETE',
                message: 'A report can only cover days that have finished (UTC).',
              },
            ],
          },
        },
        'fixture',
      ),
    );
  const result = await generateReport(start, end);
  expect(result.fieldErrors?.periodEnd).toContain('have finished');
  expect(result.check).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  { ...draft, id: other },
  { ...draft, generatedBy: other },
  published,
  { ...draft, body: { ...body, cases: { ...body.cases, total: 21 } } },
  { ...draft, body: { ...body, futureSection: { total: 20 } } },
  null,
])('stale or differing immutable reviewed snapshot cannot be published %j', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce(raw);
  const result = await publishReport(draft);
  expect(result.check).toBe(true);
  expect(result.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(1);
});
it('exact publish 200 followed by actual anonymous public read; compare every stored aggregate including future fields', async () => {
  const reviewed = {
    ...draft,
    body: { ...body, futureSection: { total: 20, breakdown: { A: 20 } } },
  };
  const accepted = { ...published, body: reviewed.body };
  vi.mocked(api)
    .mockResolvedValueOnce(reviewed)
    .mockResolvedValueOnce(accepted)
    .mockResolvedValueOnce({
      ...publiclyReadable,
      body: { ...body, futureSection: { breakdown: { A: 20 }, total: 20 } },
    });
  const result = await publishReport(reviewed);
  expect(result.success).toContain('Anyone');
  expect(api).toHaveBeenNthCalledWith(1, `${path}/${id}`, read);
  expect(api).toHaveBeenNthCalledWith(2, `${path}/${id}/publish`, {
    method: 'POST',
    expectedStatus: 200,
  });
  expect(api).toHaveBeenNthCalledWith(3, publicPath, { ...read, anonymous: true });
});
it.each([
  draft,
  { ...published, id: other },
  { ...published, body: { ...body, cases: { total: 30, breakdown: { USER_REPORT: 30 } } } },
  null,
])('wrong publish response never calls public route %j', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce(draft).mockResolvedValueOnce(raw);
  const r = await publishReport(draft);
  expect(r.check).toBe(true);
  expect(r.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  { ...publiclyReadable, id: other },
  { ...publiclyReadable, generatedBy: actor },
  { ...publiclyReadable, publishedBy: actor },
  { ...publiclyReadable, unexpectedStaffMetadata: actor },
  { ...publiclyReadable, body: { ...body, cases: { total: 30, breakdown: { USER_REPORT: 30 } } } },
  { ...publiclyReadable, publishedAt: '2026-12-25T13:00:00Z' },
  null,
])('bad public receipt never claims publication or retries %j', async (raw) => {
  vi.mocked(api)
    .mockResolvedValueOnce(draft)
    .mockResolvedValueOnce(published)
    .mockResolvedValueOnce(raw);
  const r = await publishReport(draft);
  expect(r.check).toBe(true);
  expect(r.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(3);
});
it.each([401, 403, 503])(
  'post-publish anonymous read failure %i remains uncertain, never a write refusal',
  async (status) => {
    vi.mocked(api)
      .mockResolvedValueOnce(draft)
      .mockResolvedValueOnce(published)
      .mockRejectedValueOnce(
        new ApiError(status, { error: { code: 'FORBIDDEN', message: 'read rejected' } }, 'fixture'),
      );
    const r = await publishReport(draft);
    expect(r.check).toBe(true);
    expect(r.success).toBeUndefined();
    expect(api).toHaveBeenCalledTimes(3);
  },
);
it('independent read of terminal state includes exact anonymous snapshot, never attributes previous action', async () => {
  vi.mocked(api).mockResolvedValueOnce(published).mockResolvedValueOnce(publiclyReadable);
  const r = await readReport(draft);
  expect(r.report?.status).toBe('PUBLISHED');
  expect(r.success).toBeUndefined();
  expect(api).toHaveBeenNthCalledWith(2, publicPath, { ...read, anonymous: true });
});
