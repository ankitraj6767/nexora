import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  checkedDecisionHistory,
  HISTORY_ACTIONS,
  readDecisionHistory,
} from './decision-history-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const reviewer = '00000000-0000-4000-8000-000000000001',
  subject = '00000000-0000-4000-8000-000000000002';
const at = '2026-12-27T12:00:00.123456789Z';
const row = {
  decisionId: '00000000-0000-4000-8000-000000000004',
  caseId: '00000000-0000-4000-8000-000000000003',
  action: 'WARNING',
  caseReason: 'SPAM',
  policyRule: 'spam.unsolicited-bulk-content',
  policyVersion: 1,
  subjectUserId: subject,
  decidedByYou: false,
  createdAt: at,
  reversed: false,
  requiresConfirmation: false,
  confirmed: false,
  legacyUnsupportedQuarantine: false,
};
const page = { items: [row], nextCursor: null, totalCount: null };
beforeEach(() => vi.clearAllMocks());
it('current native visible metadata preserves withheld reviewer and does not project extra evidence', () => {
  const raw = {
    ...page,
    items: [{ ...row, rationale: 'Synthetic hidden detail', reporterId: reviewer }],
  };
  const result = checkedDecisionHistory(raw, {});
  expect(result).toEqual({ items: [row], nextCursor: null });
  expect(JSON.stringify(result)).not.toContain('Synthetic hidden detail');
  expect(result?.items[0]).not.toHaveProperty('decidedBy');
  expect(HISTORY_ACTIONS).toContain('COMMUNITY_QUARANTINE');
  expect(HISTORY_ACTIONS).toContain('LAW_ENFORCEMENT_REFERRAL');
});
it('current selected own actor/subject/action/date uses only exact visible native receipt', () => {
  const own = { ...row, decidedBy: reviewer, decidedByYou: true };
  const filters = {
    action: 'WARNING',
    actorId: reviewer,
    ownActor: reviewer,
    subjectUserId: subject,
    since: '2026-12-27T00:00:00Z',
    until: '2026-12-28T00:00:00Z',
  };
  expect(checkedDecisionHistory({ ...page, items: [own] }, filters)).toEqual({
    items: [own],
    nextCursor: null,
  });
  expect(checkedDecisionHistory(page, filters)).toBeNull();
  expect(
    checkedDecisionHistory({ ...page, items: [{ ...own, decidedByYou: false }] }, filters),
  ).toBeNull();
  expect(
    checkedDecisionHistory({ ...page, items: [{ ...own, subjectUserId: reviewer }] }, filters),
  ).toBeNull();
  expect(
    checkedDecisionHistory(
      { ...page, items: [{ ...own, createdAt: '2026-12-28T00:00:00Z' }] },
      filters,
    ),
  ).toBeNull();
});
it('legacy unsupported quarantine receipt can have historical signature, never inferred as active', () => {
  const legacy = {
    ...row,
    action: 'COMMUNITY_QUARANTINE',
    legacyUnsupportedQuarantine: true,
    confirmed: true,
  };
  expect(
    checkedDecisionHistory({ ...page, items: [legacy] }, { action: 'COMMUNITY_QUARANTINE' }),
  ).toEqual({ items: [legacy], nextCursor: null });
  const genuine = {
    ...legacy,
    legacyUnsupportedQuarantine: false,
    requiresConfirmation: true,
    confirmed: false,
  };
  expect(checkedDecisionHistory({ ...page, items: [genuine] }, {})).not.toBeNull();
  expect(
    checkedDecisionHistory({ ...page, items: [{ ...legacy, requiresConfirmation: true }] }, {}),
  ).toBeNull();
});
it('exact reversal and appeal states, no reconstructed status', () => {
  const reversed = {
    ...row,
    reversed: true,
    reversedAt: '2026-12-27T12:00:01Z',
    appeal: {
      appealId: '00000000-0000-4000-8000-000000000005',
      status: 'DECIDED',
      outcome: 'OVERTURNED',
    },
  };
  expect(checkedDecisionHistory({ ...page, items: [reversed] }, {})).not.toBeNull();
  expect(
    checkedDecisionHistory({ ...page, items: [{ ...reversed, reversedAt: undefined }] }, {}),
  ).toBeNull();
  expect(
    checkedDecisionHistory(
      { ...page, items: [{ ...reversed, appeal: { ...reversed.appeal, outcome: 'UNKNOWN' } }] },
      {},
    ),
  ).toBeNull();
  expect(
    checkedDecisionHistory(
      { ...page, items: [{ ...reversed, appeal: { ...reversed.appeal, status: 'IN_REVIEW' } }] },
      {},
    ),
  ).toBeNull();
});
it.each([
  { ...row, decisionId: 'bad' },
  { ...row, caseId: 'bad' },
  { ...row, action: 'UNKNOWN' },
  { ...row, policyVersion: 0 },
  { ...row, legacyUnsupportedQuarantine: undefined },
  { ...row, legacyUnsupportedQuarantine: true },
  { ...row, requiresConfirmation: true },
  { ...row, decidedByYou: true },
  { ...row, reversedAt: at },
  { ...row, createdAt: '2026-02-31T12:00:00Z' },
])('rejects malformed decision metadata %s', (raw) =>
  expect(checkedDecisionHistory({ ...page, items: [raw] }, {})).toBeNull(),
);
it('keeps native ordered UUID/nanosecond ties and genuine empty opaque continuation', () => {
  const older = { ...row, decisionId: '00000000-0000-4000-8000-000000000003' };
  expect(checkedDecisionHistory({ ...page, items: [row, older] }, {})).not.toBeNull();
  expect(checkedDecisionHistory({ ...page, items: [older, row] }, {})).toBeNull();
  expect(checkedDecisionHistory({ ...page, items: [row, row] }, {})).toBeNull();
  expect(
    checkedDecisionHistory({ ...page, items: [], nextCursor: 'next_123' }, {}, 'prior'),
  ).toEqual({ items: [], nextCursor: 'next_123' });
  expect(
    checkedDecisionHistory({ ...page, items: [], nextCursor: 'prior' }, {}, 'prior'),
  ).toBeNull();
});
it('exact native200 selected query and opaque cursor, invalid local filters do not issue broad read', async () => {
  const own = { ...row, decidedBy: reviewer, decidedByYou: true };
  const filters = {
    action: 'WARNING',
    actorId: reviewer,
    ownActor: reviewer,
    subjectUserId: subject,
    since: '2026-12-27T00:00:00Z',
    until: '2026-12-28T00:00:00Z',
  };
  expect(await readDecisionHistory({ ...filters, ownActor: subject })).toMatchObject({
    status: 'error',
  });
  expect(await readDecisionHistory({ ...filters, since: '2026-02-31T00:00:00Z' })).toMatchObject({
    status: 'error',
  });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce({ ...page, items: [own] });
  expect(await readDecisionHistory(filters, 'prior_123')).toMatchObject({ status: 'ok' });
  const [path, opts] = vi.mocked(api).mock.calls[0] ?? [];
  const url = new URL(path ?? '', 'http://localhost');
  expect(url.pathname).toBe('/api/v1/moderation/decisions');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    action: 'WARNING',
    actorId: reviewer,
    subjectUserId: subject,
    since: filters.since,
    until: filters.until,
    cursor: 'prior_123',
    limit: '50',
  });
  expect(opts).toEqual({ expectedStatus: 200, cache: 'no-store' });
});
it('native403/transport/malformed distinct from true empty decision receipt', async () => {
  vi.mocked(api)
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'Denied'),
    )
    .mockRejectedValueOnce(new Error('Synthetic outage'))
    .mockResolvedValueOnce({ ...page, items: [{ ...row, caseId: 'bad' }] });
  expect(await readDecisionHistory({})).toEqual({ status: 'forbidden' });
  expect(await readDecisionHistory({})).toMatchObject({ status: 'error' });
  expect(await readDecisionHistory({})).toMatchObject({ status: 'error' });
});
