import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedPendingReviews, readPendingReviews } from './pending-review';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = '00000000-0000-4000-8000-000000000001';
const caseId = '00000000-0000-4000-8000-000000000002';
const other = '00000000-0000-4000-8000-000000000003';
const base = {
  decisionId: id,
  caseId,
  action: 'COMMUNITY_QUARANTINE',
  policyRule: 'synthetic.rule',
  createdAt: '2026-12-26T00:00:00Z',
};
const notice = {
  durationSeconds: 86400,
  ownerExplanation: 'Synthetic owner explanation\nSecond line',
  ownerRemediation: 'Synthetic remediation',
};
beforeEach(() => vi.resetAllMocks());
it('actual native200 queue, exact marker-only immutable duration and recipient-facing text', async () => {
  vi.mocked(api).mockResolvedValueOnce([{ ...base, ...notice }]);
  expect(await readPendingReviews()).toEqual({
    status: 'ready',
    rows: [{ ...base, quarantine: notice }],
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/moderation/decisions/awaiting-confirmation?limit=50',
    { expectedStatus: 200, cache: 'no-store' },
  );
});
it.each([
  {},
  { ...notice, durationSeconds: 0 },
  { ...notice, durationSeconds: 86401 },
  { ...notice, durationSeconds: '86400' },
  { ...notice, ownerExplanation: null },
  { ...notice, ownerRemediation: null },
  { ...notice, ownerExplanation: '   ' },
  { ...notice, ownerRemediation: 'x'.repeat(501) },
  { ...notice, ownerExplanation: 'x'.repeat(1001) },
  { ...notice, ownerExplanation: ' ' + notice.ownerExplanation },
])(
  'incomplete or malformed marker notice never displays partial recipient explanation %j',
  (raw) => {
    expect(checkedPendingReviews([{ ...base, ...raw }])).toEqual([{ ...base, quarantine: null }]);
  },
);
it('valid 24h and 7d both exact, existing non-quarantine rows unchanged', () => {
  expect(
    checkedPendingReviews([
      { ...base, ...notice, durationSeconds: 604800 },
      { ...base, decisionId: other, action: 'PERMANENT_BAN' },
    ]),
  ).toEqual([
    { ...base, quarantine: { ...notice, durationSeconds: 604800 } },
    { ...base, decisionId: other, action: 'PERMANENT_BAN', quarantine: null },
  ]);
  expect(
    checkedPendingReviews([
      {
        ...base,
        action: 'LAW_ENFORCEMENT_REFERRAL',
        durationSeconds: null,
        ownerExplanation: null,
        ownerRemediation: null,
      },
    ]),
  ).toEqual([{ ...base, action: 'LAW_ENFORCEMENT_REFERRAL', quarantine: null }]);
});
it.each(
  [
    [{ ...base, decisionId: 'bad' }],
    [{ ...base, caseId: 'bad' }],
    [{ ...base, policyRule: '' }],
    [{ ...base, action: 'NO_ACTION' }],
    [{ ...base, createdAt: '2026-02-30T00:00:00Z' }],
    [base, base],
    [{ ...base, action: 'PERMANENT_BAN', ...notice }],
  ].map((raw) => ({ raw })),
)('corrupt target/unknown action cannot become an actionable non-quarantine row %j', ({ raw }) =>
  expect(checkedPendingReviews(raw)).toBeNull(),
);
it('native denial, transport/malformed unavailable and genuine empty distinct', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
  );
  expect(await readPendingReviews()).toEqual({ status: 'denied' });
  vi.mocked(api).mockResolvedValueOnce(null);
  expect(await readPendingReviews()).toEqual({ status: 'unavailable' });
  vi.mocked(api).mockResolvedValueOnce([]);
  expect(await readPendingReviews()).toEqual({ status: 'ready', rows: [] });
});
