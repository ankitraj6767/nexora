import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedCaseDetail, readCaseDetail } from './case-detail-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = (n: number) => '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const at = '2026-12-27T12:00:00.123456Z';
const summary = {
  caseId: id(1),
  reason: 'SPAM',
  severity: 2,
  queueName: 'SEV_STANDARD',
  priorityScore: 35,
  escalated: false,
  status: 'IN_REVIEW',
  targetType: 'POST',
  targetId: id(2),
  distinctReporters: 1,
  createdAt: at,
  slaDeadline: '2026-12-28T12:00:00Z',
  overdue: false,
};
const reports = [
  { reason: 'SPAM', detail: 'Synthetic authorized report', withdrawn: false, createdAt: at },
];
const subject = {
  userId: id(3),
  handle: 'synthetic_user',
  activeStrikeWeight: 1.25,
  visibleStrikes: 10,
  priorCases: 25,
  distinctRecentReporters: 4,
};
const priorDecisions = [
  {
    decisionId: id(4),
    action: 'COMMUNITY_QUARANTINE',
    policyRule: 'synthetic.rule',
    reversed: true,
    createdAt: at,
    requiresConfirmation: false,
    confirmed: true,
    legacyUnsupportedQuarantine: true,
  },
];
const detail = {
  summary,
  reports,
  subject,
  priorDecisions,
  assignedToYou: true,
  policyVersion: 1,
  minimumRole: 'MODERATOR',
};
beforeEach(() => vi.clearAllMocks());
it('exact route and only existing authorized report/subject/prior metadata, no reporter identity or omitted raw fields', () => {
  const raw = {
    ...detail,
    reports: [{ ...reports[0], reporterId: id(90) }],
    summary: { ...summary, raw: 'not shown' },
    priorDecisions: [{ ...priorDecisions[0], rationale: 'not shown' }],
  };
  expect(checkedCaseDetail(raw, summary.caseId)).toEqual(detail);
  expect(checkedCaseDetail(raw, id(20))).toBeNull();
});
it('native legacy targetless pair and unresolved subject handle remain exact readable metadata', () => {
  const raw = {
    ...detail,
    summary: { ...summary, targetType: null, targetId: null },
    subject: { ...subject, handle: null },
  };
  const checked = checkedCaseDetail(raw, summary.caseId);
  expect(checked?.summary).toMatchObject({ targetType: null, targetId: null });
  expect(checked?.subject).toMatchObject({ userId: subject.userId });
  expect(checked?.subject).not.toHaveProperty('handle');
  expect(
    checkedCaseDetail(
      { ...detail, summary: { ...summary, targetType: 'CONVERSATION' } },
      summary.caseId,
    ),
  ).not.toBeNull();
});
it.each([
  { ...detail, summary: { ...summary, caseId: id(20) } },
  { ...detail, summary: { ...summary, targetId: 'bad' } },
  { ...detail, summary: { ...summary, targetType: null } },
  { ...detail, summary: { ...summary, severity: 6 } },
  { ...detail, summary: { ...summary, priorityScore: 101 } },
  { ...detail, summary: { ...summary, status: 'UNKNOWN' } },
  { ...detail, summary: { ...summary, createdAt: '2026-02-31T12:00:00Z' } },
  { ...detail, assignedToYou: 'true' },
  { ...detail, subject: { ...subject, visibleStrikes: 11 } },
  { ...detail, subject: { ...subject, priorCases: 26 } },
  { ...detail, reports: [{ ...reports[0], withdrawn: 'false' }] },
  { ...detail, reports: [{ ...reports[0], detail: 'x'.repeat(2001) }] },
  { ...detail, priorDecisions: [{ ...priorDecisions[0], legacyUnsupportedQuarantine: 'true' }] },
])('rejects malformed or mismatched current case %s', (raw) =>
  expect(checkedCaseDetail(raw, summary.caseId)).toBeNull(),
);
it('native reports oldest first and prior decisions newest first; arbitrary tied order preserved, no duplicate decision', () => {
  const later = { ...reports[0], createdAt: '2026-12-27T12:00:01Z', withdrawn: true };
  expect(
    checkedCaseDetail({ ...detail, reports: [...reports, later] }, summary.caseId),
  ).not.toBeNull();
  expect(checkedCaseDetail({ ...detail, reports: [later, ...reports] }, summary.caseId)).toBeNull();
  const earlier = { ...priorDecisions[0], decisionId: id(5), createdAt: '2026-12-27T11:00:00Z' };
  expect(
    checkedCaseDetail({ ...detail, priorDecisions: [...priorDecisions, earlier] }, summary.caseId),
  ).not.toBeNull();
  expect(
    checkedCaseDetail({ ...detail, priorDecisions: [earlier, ...priorDecisions] }, summary.caseId),
  ).toBeNull();
  expect(
    checkedCaseDetail(
      { ...detail, priorDecisions: [...priorDecisions, ...priorDecisions] },
      summary.caseId,
    ),
  ).toBeNull();
});
it('exact native200 current route, invalid local UUID no read and native404 indistinguishable from inaccessible', async () => {
  expect(await readCaseDetail('bad')).toEqual({ status: 'not-found' });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api)
    .mockResolvedValueOnce(detail)
    .mockRejectedValueOnce(
      new ApiError(404, { error: { code: 'CASE_NOT_FOUND', message: 'Not found' } }, 'Missing'),
    )
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'Denied'),
    )
    .mockRejectedValueOnce(new Error('Synthetic outage'))
    .mockResolvedValueOnce({ ...detail, summary: { ...summary, caseId: id(20) } });
  expect(await readCaseDetail(summary.caseId)).toEqual({ status: 'ok', data: detail });
  expect(vi.mocked(api).mock.calls[0]).toEqual([
    '/api/v1/moderation/cases/' + summary.caseId,
    { expectedStatus: 200, cache: 'no-store' },
  ]);
  expect(await readCaseDetail(summary.caseId)).toEqual({ status: 'not-found' });
  expect(await readCaseDetail(summary.caseId)).toEqual({ status: 'forbidden' });
  expect(await readCaseDetail(summary.caseId)).toMatchObject({ status: 'error' });
  expect(await readCaseDetail(summary.caseId)).toMatchObject({ status: 'error' });
});
