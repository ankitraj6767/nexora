import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedAppealQueue, readAppealQueue } from './appeal-queue-read';
import { appealReviewContext } from './review-context';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = (n: number) => '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const original = {
  caseId: id(3),
  action: 'FEATURE_RESTRICTION',
  policyRule: 'synthetic.rule',
  durationSeconds: 1800,
};
const row = {
  appealId: id(1),
  decisionId: id(2),
  status: 'RECEIVED',
  createdAt: '2026-12-25T00:00:00Z',
  slaDeadline: '2027-01-01T00:00:00Z',
  overdue: false,
  statement: 'Synthetic statement',
  structuredReason: 'synthetic',
  canAssign: true,
  canDecide: true,
  originalDecision: original,
};
beforeEach(() => vi.clearAllMocks());
it('exact authorized queue projection contains existing statement/context only, never raw extras', () => {
  const result = checkedAppealQueue([
    {
      ...row,
      appellantId: id(99),
      originalDecision: { ...original, internalRationale: 'not shown' },
    },
  ]);
  expect(result).toEqual([row]);
  expect(result?.[0]).not.toHaveProperty('appellantId');
  expect(result?.[0]?.originalDecision).not.toHaveProperty('internalRationale');
});
it('older or incomplete authorized context remains routing-only, no raw context or inferred decision', () => {
  for (const raw of [
    { ...row, canAssign: undefined, canDecide: undefined },
    { ...row, canAssign: false, canDecide: false },
    { ...row, canAssign: false, originalDecision: null },
    { ...row, canAssign: false, originalDecision: { ...original, durationSeconds: null } },
    { ...row, canAssign: false, originalDecision: { ...original, action: 'UNKNOWN' } },
  ]) {
    const checked = checkedAppealQueue([raw])?.[0];
    expect(checked).toMatchObject({ appealId: row.appealId, canAssign: false, canDecide: false });
    expect(checked).not.toHaveProperty('originalDecision');
    expect(checked && appealReviewContext(checked)).toBeNull();
  }
  expect(checkedAppealQueue([{ ...row, originalDecision: null }])?.[0]).toMatchObject({
    canAssign: true,
    canDecide: false,
  });
  expect(
    checkedAppealQueue([{ ...row, status: 'IN_REVIEW', canAssign: false }])?.[0],
  ).toMatchObject({ canAssign: false, canDecide: true });
});
it.each([
  { ...row, appealId: 'bad' },
  { ...row, decisionId: 'bad' },
  { ...row, status: 'DECIDED' },
  { ...row, status: 'IN_REVIEW', canAssign: true },
  { ...row, canDecide: 'true' },
  { ...row, overdue: 'false' },
  { ...row, createdAt: '2026-02-31T00:00:00Z' },
  { ...row, slaDeadline: row.createdAt },
  { ...row, statement: 'x'.repeat(2001) },
  { ...row, structuredReason: 'x'.repeat(49) },
])('rejects invalid current pending metadata %s', (raw) =>
  expect(checkedAppealQueue([raw])).toBeNull(),
);
it('native deadline then filed order, exact ties retained, duplicate or oversized queue refused', () => {
  const tied = { ...row, appealId: id(4), decisionId: id(5) };
  expect(checkedAppealQueue([tied, row])).toEqual([tied, row]);
  expect(checkedAppealQueue([{ ...row, slaDeadline: '2027-01-02T00:00:00Z' }, tied])).toBeNull();
  expect(checkedAppealQueue([{ ...row, createdAt: '2026-12-26T00:00:00Z' }, tied])).toBeNull();
  expect(checkedAppealQueue([row, row])).toBeNull();
  expect(checkedAppealQueue([row, { ...row, appealId: id(9) }])).toBeNull();
  expect(
    checkedAppealQueue(
      Array.from({ length: 51 }, (_, i) => ({
        ...row,
        appealId: id(100 + i),
        decisionId: id(200 + i),
      })),
    ),
  ).toBeNull();
});
it('native200 exact current read and independent denied/unavailable/malformed vs empty', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce([row])
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'Denied'),
    )
    .mockRejectedValueOnce(new Error('Synthetic outage'))
    .mockResolvedValueOnce({ items: [] })
    .mockResolvedValueOnce([]);
  expect(await readAppealQueue()).toEqual({ status: 'ok', data: [row] });
  expect(vi.mocked(api).mock.calls[0]).toEqual([
    '/api/v1/moderation/appeals?limit=50',
    { expectedStatus: 200, cache: 'no-store' },
  ]);
  expect(await readAppealQueue()).toEqual({ status: 'forbidden' });
  expect(await readAppealQueue()).toMatchObject({ status: 'error' });
  expect(await readAppealQueue()).toMatchObject({ status: 'error' });
  expect(await readAppealQueue()).toEqual({ status: 'ok', data: [] });
});
