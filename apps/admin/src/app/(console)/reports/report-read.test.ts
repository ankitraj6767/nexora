import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedReports, readReportSection, readAccountReports } from './report-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = '00000000-0000-4000-8000-000000000003',
  caseId = '00000000-0000-4000-8000-000000000002',
  targetId = '00000000-0000-4000-8000-000000000001',
  actor = '00000000-0000-4000-8000-000000000004';
const date = '2026-12-26T12:00:00.000000001Z';
const row = {
  reportId: id,
  reason: 'SPAM',
  targetType: 'POST',
  targetId,
  caseId,
  status: 'OPEN',
  caseStatus: 'OPEN',
  withdrawn: false,
  createdAt: date,
};
const page = { items: [row], nextCursor: null, totalCount: null };
beforeEach(() => vi.resetAllMocks());
it('whitelists current exact metadata and never projects surplus reporter text or identity', () => {
  expect(
    checkedReports(
      {
        ...page,
        items: [
          {
            ...row,
            reporterId: actor,
            detail: 'Synthetic withheld report',
            reporterHandle: 'private-fixture',
          },
        ],
      },
      { reason: 'spam', status: 'open' },
    ),
  ).toEqual({ items: [row], nextCursor: null });
});
it('withdrawn status has exact linked case state and chronological withdrawal', () => {
  expect(
    checkedReports(
      {
        ...page,
        items: [
          {
            ...row,
            status: 'WITHDRAWN',
            withdrawn: true,
            withdrawnAt: '2026-12-26T12:00:00.000000002Z',
          },
        ],
      },
      { status: 'WITHDRAWN' },
    ),
  ).not.toBeNull();
  expect(
    checkedReports(
      {
        ...page,
        items: [
          {
            ...row,
            status: 'WITHDRAWN',
            withdrawn: true,
            withdrawnAt: '2026-12-26T12:00:00.000000000Z',
          },
        ],
      },
      {},
    ),
  ).toBeNull();
});
it.each([
  { ...row, reportId: 'bad' },
  { ...row, caseId: null },
  { ...row, subjectUserId: 'bad' },
  { ...row, caseStatus: 'UNKNOWN' },
  { ...row, status: 'CLOSED' },
  { ...row, withdrawn: true },
  { ...row, withdrawnAt: date },
  { ...row, targetType: 'UNKNOWN' },
  { ...row, createdAt: '2026-02-30T00:00:00Z' },
])('rejects malformed or inconsistent native row', (bad) => {
  expect(checkedReports({ ...page, items: [bad] }, {})).toBeNull();
});
it('filter mismatch and duplicate/out-of-order receipt are unavailable', () => {
  expect(checkedReports(page, { reason: 'HATE_SPEECH' })).toBeNull();
  expect(checkedReports(page, { status: 'REOPENED' })).toBeNull();
  expect(checkedReports(page, { targetType: 'USER' })).toBeNull();
  expect(checkedReports({ ...page, items: [row, row] }, {})).toBeNull();
  expect(checkedReports({ ...page, items: [row, { ...row, reportId: actor }] }, {})).toBeNull();
});
it('USER filter uses actual PROFILE alias, historical CONVERSATION is metadata only', () => {
  expect(
    checkedReports({ ...page, items: [{ ...row, targetType: 'PROFILE' }] }, { targetType: 'USER' }),
  ).not.toBeNull();
  expect(
    checkedReports({ ...page, items: [{ ...row, targetType: 'CONVERSATION' }] }, {}),
  ).not.toBeNull();
});
it('preserves empty continuation and rejects repeated or missing cursor', () => {
  expect(checkedReports({ ...page, items: [], nextCursor: 'next_123' }, {})).toEqual({
    items: [],
    nextCursor: 'next_123',
  });
  expect(checkedReports({ ...page, nextCursor: 'next_123' }, {}, 'next_123')).toBeNull();
  expect(checkedReports({ items: [] }, {})).toBeNull();
});
it('uses exact native200 no-store; denied and malformed not empty', async () => {
  const path = '/api/v1/moderation/reports?limit=50';
  vi.mocked(api).mockResolvedValueOnce({ items: [], nextCursor: null, totalCount: null });
  expect(await readReportSection(path, (raw) => checkedReports(raw, {}))).toEqual({
    status: 'ok',
    data: { items: [], nextCursor: null },
  });
  expect(api).toHaveBeenCalledWith(path, { expectedStatus: 200, cache: 'no-store' });
  vi.mocked(api).mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'));
  expect(await readReportSection(path, (raw) => checkedReports(raw, {}))).toEqual({
    status: 'forbidden',
  });
  vi.mocked(api).mockResolvedValueOnce([]);
  expect(await readReportSection(path, (raw) => checkedReports(raw, {}))).toMatchObject({
    status: 'error',
  });
});

it('account report adapter requires exact selected subject and preserves empty native continuation', () => {
  const selected = { ...row, subjectUserId: actor };
  expect(
    checkedReports({ ...page, items: [selected] }, { subjectUserId: actor }, undefined, 25),
  ).toEqual({ items: [selected], nextCursor: null });
  expect(checkedReports(page, { subjectUserId: actor }, undefined, 25)).toBeNull();
  expect(
    checkedReports(
      { ...page, items: [{ ...selected, subjectUserId: targetId }] },
      { subjectUserId: actor },
      undefined,
      25,
    ),
  ).toBeNull();
  expect(
    checkedReports(
      { ...page, items: [], nextCursor: 'next_abc' },
      { subjectUserId: actor },
      'prior',
      25,
    ),
  ).toEqual({ items: [], nextCursor: 'next_abc' });
  expect(
    checkedReports(
      { ...page, items: [], nextCursor: 'prior' },
      { subjectUserId: actor },
      'prior',
      25,
    ),
  ).toBeNull();
});
it('account report adapter imposes the exact 25-item selected limit separately from global reports', () => {
  const rows = Array.from({ length: 26 }, (_, index) => ({
    ...row,
    subjectUserId: actor,
    reportId: '00000000-0000-4000-8000-' + String(100 - index).padStart(12, '0'),
  }));
  expect(checkedReports({ ...page, items: rows }, { subjectUserId: actor })).not.toBeNull();
  expect(
    checkedReports({ ...page, items: rows }, { subjectUserId: actor }, undefined, 25),
  ).toBeNull();
});
it('explicit current account report query uses native200 selected subject/limit and opaque continuation', async () => {
  const selected = { ...row, subjectUserId: actor };
  vi.mocked(api)
    .mockResolvedValueOnce({
      ...page,
      items: [{ ...selected, reporterId: targetId, detail: 'Synthetic withheld' }],
    })
    .mockResolvedValueOnce({ ...page, items: [{ ...selected, subjectUserId: targetId }] });
  expect(await readAccountReports(actor, 'prior_123')).toEqual({
    status: 'ok',
    data: { items: [selected], nextCursor: null },
  });
  expect(api).toHaveBeenCalledWith(
    '/api/v1/moderation/reports?subjectUserId=' + actor + '&limit=25&cursor=prior_123',
    { expectedStatus: 200, cache: 'no-store' },
  );
  expect(await readAccountReports(actor)).toMatchObject({ status: 'error' });
  expect(await readAccountReports('invalid')).toMatchObject({ status: 'error' });
  expect(api).toHaveBeenCalledTimes(2);
});
