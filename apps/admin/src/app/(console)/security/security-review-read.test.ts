import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  checkedSecuritySummary,
  checkedSecuritySignals,
  readSecuritySummary,
  readSecuritySignals,
} from './security-review-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = (n: number) => '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const at = '2026-12-27T12:00:00.123456Z';
const start = '2026-12-20T12:00:00.123456Z';
const row = {
  id: id(99),
  type: 'SUSPICIOUS_LOGIN',
  subjectType: 'USER',
  subjectUserId: id(1),
  score: 0.42,
  detector: 'synthetic',
  occurrences: 3,
  status: 'OPEN',
  firstSeenAt: start,
  lastSeenAt: at,
  detail: { synthetic: 'example' },
};
const filters = {
  status: 'OPEN',
  type: row.type,
  subjectUserId: row.subjectUserId,
  minScore: '0.421',
};
const page = (items: unknown[], nextCursor: string | null = null) => ({
  items,
  nextCursor,
  totalCount: null,
});
const groups = [
  {
    group: 'SUSPICIOUS_LOGINS',
    types: ['SUSPICIOUS_LOGIN', 'LOGIN_FAILURE_BURST', 'CREDENTIAL_STUFFING'],
    signals: 2,
    occurrences: 3,
    open: 1,
    lastSeenAt: at,
    byType: [{ type: row.type, signals: 2, occurrences: 3, accounts: 1 }],
    topAccounts: [
      { userId: id(2), signals: 1, occurrences: 8, lastSeenAt: at },
      { userId: id(1), signals: 2, occurrences: 3, lastSeenAt: at },
    ],
  },
  {
    group: 'SUSPECTED_BOTS',
    types: [
      'REGISTRATION_CLUSTER',
      'SIGNUP_VELOCITY_DEVICE',
      'DUPLICATE_CONTENT',
      'FOLLOW_CHURN',
      'BLOCKED_LINK',
      'SUSPICIOUS_LINK',
    ],
    signals: 0,
    occurrences: 0,
    open: 0,
    byType: [],
    topAccounts: [],
  },
  {
    group: 'ATO_SEQUENCES',
    types: ['ATO_SEQUENCE'],
    signals: 0,
    occurrences: 0,
    open: 0,
    byType: [],
    topAccounts: [],
  },
  {
    group: 'RATE_LIMIT_VIOLATIONS',
    types: ['RATE_LIMIT_VIOLATION'],
    signals: 0,
    occurrences: 0,
    open: 0,
    byType: [],
    topAccounts: [],
  },
];
const summary = { windowStart: start, generatedAt: at, groups };
beforeEach(() => vi.clearAllMocks());
it('native selected window and current four groups, exact per-type sums; separate top query no atomic total inference', () => {
  expect(checkedSecuritySummary(summary, 'P7D', 0)).toEqual(summary);
  expect(
    checkedSecuritySummary({ ...summary, generatedAt: '2026-12-27T12:00:00.223456Z' }, 'P7D', 100),
  ).not.toBeNull();
  expect(checkedSecuritySummary(summary, 'P1D', 0)).toBeNull();
  expect(checkedSecuritySummary(summary, 'constructor', 0)).toBeNull();
});
it.each([
  { ...groups[0], group: 'WRONG' },
  { ...groups[0], types: ['SUSPICIOUS_LOGIN'] },
  { ...groups[0], signals: 3 },
  { ...groups[0], occurrences: 4 },
  { ...groups[0], open: 3 },
  { ...groups[0], lastSeenAt: '2026-12-19T12:00:00Z' },
  { ...groups[0], byType: [{ type: 'WRONG', signals: 2, occurrences: 3, accounts: 1 }] },
  { ...groups[0], topAccounts: [...groups[0]!.topAccounts].reverse() },
])('rejects inconsistent native group/count/order %s', (raw) =>
  expect(
    checkedSecuritySummary({ ...summary, groups: [raw, ...groups.slice(1)] }, 'P7D', 0),
  ).toBeNull(),
);
it('exact visible selected current signal preserves existing map, no extra identifier projection', () => {
  const result = checkedSecuritySignals(
    page([{ ...row, subjectHash: 'not shown', raw: 'not shown' }]),
    filters,
  );
  expect(result?.items[0]).toMatchObject(row);
  expect(result?.items[0]).not.toHaveProperty('subjectHash');
  expect(result?.items[0]).not.toHaveProperty('raw');
  const historical = { ...row, subjectType: 'USER', subjectUserId: null };
  expect(checkedSecuritySignals(page([historical]), { status: 'ALL' })).not.toBeNull();
  const key = { ...row, subjectType: 'KEY', subjectUserId: null };
  expect(checkedSecuritySignals(page([key]), { status: 'ALL' })).not.toBeNull();
});
it.each([
  { ...row, id: 'bad' },
  { ...row, type: 'WRONG' },
  { ...row, subjectUserId: id(3) },
  { ...row, subjectType: 'KEY' },
  { ...row, score: 0.3 },
  { ...row, occurrences: 0 },
  { ...row, detail: { nested: { x: 'y' } } },
  { ...row, status: 'DISMISSED' },
  { ...row, firstSeenAt: '2026-02-31T12:00:00Z' },
  { ...row, triagedBy: id(4) },
])('rejects malformed or wrong selected signal %s', (raw) =>
  expect(checkedSecuritySignals(page([raw]), filters)).toBeNull(),
);
it('native status attribution, legitimate updated lastSeen after triage, exact ms UUID order and continuation', () => {
  const triaged = {
    ...row,
    status: 'ACKNOWLEDGED',
    triagedBy: id(4),
    triagedAt: '2026-12-25T12:00:00Z',
    triageNote: 'Synthetic note',
  };
  expect(checkedSecuritySignals(page([triaged]), { status: 'ALL' })).not.toBeNull();
  expect(
    checkedSecuritySignals(page([{ ...triaged, triagedBy: null }]), { status: 'ALL' }),
  ).toBeNull();
  const older = { ...row, id: id(98), lastSeenAt: '2026-12-27T12:00:00.123999Z' };
  expect(checkedSecuritySignals(page([row, older]), filters)).not.toBeNull();
  expect(checkedSecuritySignals(page([older, row]), filters)).toBeNull();
  expect(checkedSecuritySignals(page([], 'next'), filters, 'prior')).toEqual({
    items: [],
    nextCursor: 'next',
  });
  expect(checkedSecuritySignals(page([], 'prior'), filters, 'prior')).toBeNull();
});
it('two exact native reads; invalid local filters never broaden or send an invalid window', async () => {
  expect(await readSecuritySummary('bad')).toMatchObject({ status: 'error' });
  expect(await readSecuritySignals({ ...filters, status: 'WRONG' })).toMatchObject({
    status: 'error',
  });
  expect(await readSecuritySignals({ ...filters, minScore: 'NaN' })).toMatchObject({
    status: 'error',
  });
  expect(await readSecuritySignals(filters, 'bad!')).toMatchObject({ status: 'error' });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api)
    .mockResolvedValueOnce(summary)
    .mockResolvedValueOnce(page([row], 'next'));
  expect(await readSecuritySummary('P7D')).toMatchObject({ status: 'ok' });
  expect(await readSecuritySignals(filters, 'prior')).toMatchObject({ status: 'ok' });
  expect(vi.mocked(api).mock.calls[0]).toEqual([
    '/api/v1/admin/security/summary?window=P7D&top=5',
    { expectedStatus: 200, cache: 'no-store' },
  ]);
  const [path, opts] = vi.mocked(api).mock.calls[1] ?? [];
  const url = new URL(path ?? '', 'http://localhost');
  expect(url.pathname).toBe('/api/v1/admin/security/signals');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    ...filters,
    limit: '50',
    cursor: 'prior',
  });
  expect(opts).toEqual({ expectedStatus: 200, cache: 'no-store' });
});
it('denied/unavailable/malformed receipts distinct from true empty list', async () => {
  vi.mocked(api)
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'Denied'),
    )
    .mockRejectedValueOnce(new Error('Synthetic outage'))
    .mockResolvedValueOnce({ items: [] })
    .mockResolvedValueOnce(page([]));
  expect(await readSecuritySummary('P7D')).toEqual({ status: 'forbidden' });
  expect(await readSecuritySignals(filters)).toMatchObject({ status: 'error' });
  expect(await readSecuritySignals(filters)).toMatchObject({ status: 'error' });
  expect(await readSecuritySignals(filters)).toEqual({
    status: 'ok',
    data: { items: [], nextCursor: null },
  });
});
