import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { EMPTY_FILTERS, type BrowseFilters, type BrowseType } from '@/lib/content-browse';
import { checkedContentBrowsePage } from './browse-receipt';
import { browseContent } from './browse-actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = (n: number) => '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const created = '2026-12-27T12:00:00.123456Z';
const row = {
  targetType: 'POST',
  targetId: id(99),
  ownerId: id(1),
  ownerHandle: 'synthetic',
  createdAt: created,
  state: 'PUBLISHED',
  audience: 'PUBLIC',
  kind: 'TEXT',
  caseTarget: { type: 'POST', id: id(99) },
  labels: [],
  reportCount: 0,
};
const receipt = (items: unknown[], extra: Record<string, unknown> = {}) => ({
  targetType: 'POST',
  items,
  scanned: items.length,
  scanLimited: false,
  ...extra,
});
const reason = 'Reviewing synthetic fixture metadata.';
beforeEach(() => vi.clearAllMocks());
it('native NON_NULL omissions normalize only nullable metadata and never forward extra content/raw fields', () => {
  const result = checkedContentBrowsePage(
    receipt([{ ...row, body: 'not shown', privateMetadata: 'not shown' }]),
    'POST',
    EMPTY_FILTERS,
    null,
  );
  expect(result).toEqual({
    targetType: 'POST',
    items: [{ ...row, slug: null, context: null, openCase: null }],
    nextCursor: null,
    scanned: 1,
    scanLimited: false,
  });
  expect(result?.items[0]).not.toHaveProperty('body');
  expect(result?.items[0]).not.toHaveProperty('privateMetadata');
});
it('native exact per-type metadata and case target relationship, short video companion or legacy self', () => {
  const cases: [BrowseType, Record<string, unknown>][] = [
    [
      'COMMENT',
      {
        targetType: 'COMMENT',
        state: 'HELD',
        kind: 'REPLY',
        context: { type: 'POST', id: id(3) },
        caseTarget: { type: 'COMMENT', id: id(99) },
        audience: null,
      },
    ],
    [
      'SHORT_VIDEO',
      {
        targetType: 'SHORT_VIDEO',
        state: 'ACTIVE',
        kind: null,
        context: { type: 'POST', id: id(3) },
        caseTarget: { type: 'POST', id: id(3) },
      },
    ],
    [
      'SHORT_VIDEO',
      {
        targetType: 'SHORT_VIDEO',
        state: 'ACTIVE',
        kind: null,
        caseTarget: { type: 'SHORT_VIDEO', id: id(99) },
      },
    ],
    [
      'STORY',
      {
        targetType: 'STORY',
        state: 'ACTIVE',
        kind: 'PHOTO',
        caseTarget: { type: 'STORY', id: id(99) },
      },
    ],
    [
      'PAGE',
      {
        targetType: 'PAGE',
        state: 'PUBLISHED',
        kind: 'VERIFIED',
        slug: 'synthetic-page',
        audience: null,
        caseTarget: { type: 'PAGE', id: id(99) },
      },
    ],
    [
      'COMMUNITY',
      {
        targetType: 'COMMUNITY',
        state: 'ACTIVE',
        kind: null,
        slug: 'synthetic-group',
        audience: 'RESTRICTED',
        caseTarget: { type: 'COMMUNITY', id: id(99) },
      },
    ],
  ];
  for (const [type, fields] of cases)
    expect(
      checkedContentBrowsePage(
        receipt([{ ...row, ...fields }], { targetType: type }),
        type,
        EMPTY_FILTERS,
        null,
      ),
    ).not.toBeNull();
  expect(
    checkedContentBrowsePage(
      receipt([{ ...row, caseTarget: { type: 'POST', id: id(3) } }]),
      'POST',
      EMPTY_FILTERS,
      null,
    ),
  ).toBeNull();
});
it.each([
  { ...row, targetId: 'bad' },
  { ...row, targetType: 'COMMENT' },
  { ...row, ownerId: 'bad' },
  { ...row, state: 'UNKNOWN' },
  { ...row, audience: 'UNKNOWN' },
  { ...row, createdAt: '2026-02-31T12:00:00Z' },
  { ...row, reportCount: -1 },
  { ...row, context: { type: 'MESSAGE', id: id(3) } },
  { ...row, labels: ['UNKNOWN'] },
  { ...row, openCase: { caseId: id(4), status: 'DECIDED', severity: 2 } },
])('rejects malformed native metadata %s', (bad) =>
  expect(checkedContentBrowsePage(receipt([bad]), 'POST', EMPTY_FILTERS, null)).toBeNull(),
);
it('exact selected state/owner/date and moderation facts, no false matching case or label', () => {
  const filters: BrowseFilters = {
    ...EMPTY_FILTERS,
    state: 'PUBLISHED',
    authorId: id(1),
    from: '2026-12-27',
    to: '2026-12-27',
    openCase: 'yes',
    labelled: 'no',
  };
  const actual = { ...row, openCase: { caseId: id(4), status: 'OPEN', severity: 2 } };
  expect(checkedContentBrowsePage(receipt([actual]), 'POST', filters, null)).not.toBeNull();
  for (const wrong of [
    { ...actual, ownerId: id(2) },
    { ...actual, state: 'DRAFT' },
    { ...actual, createdAt: '2026-12-28T00:00:00Z' },
    { ...actual, labels: ['SENSITIVE'] },
    row,
  ])
    expect(checkedContentBrowsePage(receipt([wrong]), 'POST', filters, null)).toBeNull();
});
it('native full precision descending tie order and bounded genuine continuation/scan-limited empty', () => {
  const older = { ...row, targetId: id(98), caseTarget: { type: 'POST', id: id(98) } };
  expect(
    checkedContentBrowsePage(receipt([row, older]), 'POST', EMPTY_FILTERS, null),
  ).not.toBeNull();
  expect(checkedContentBrowsePage(receipt([older, row]), 'POST', EMPTY_FILTERS, null)).toBeNull();
  expect(checkedContentBrowsePage(receipt([row, row]), 'POST', EMPTY_FILTERS, null)).toBeNull();
  const rows = Array.from({ length: 25 }, (_, i) => ({
    ...row,
    targetId: id(99 - i),
    caseTarget: { type: 'POST', id: id(99 - i) },
  }));
  expect(
    checkedContentBrowsePage(
      receipt(rows, { scanned: 26, nextCursor: 'next' }),
      'POST',
      EMPTY_FILTERS,
      null,
    ),
  ).not.toBeNull();
  expect(
    checkedContentBrowsePage(
      receipt([row], { scanned: 2, nextCursor: 'next' }),
      'POST',
      EMPTY_FILTERS,
      null,
    ),
  ).toBeNull();
  const f: BrowseFilters = { ...EMPTY_FILTERS, openCase: 'yes' };
  expect(
    checkedContentBrowsePage(
      receipt([], { scanned: 500, scanLimited: true, nextCursor: 'next' }),
      'POST',
      f,
      'prior',
    ),
  ).toMatchObject({ items: [], nextCursor: 'next', scanLimited: true });
  expect(
    checkedContentBrowsePage(
      receipt([], { scanned: 500, scanLimited: true, nextCursor: 'prior' }),
      'POST',
      f,
      'prior',
    ),
  ).toBeNull();
  expect(
    checkedContentBrowsePage(
      receipt([], { scanned: 500, scanLimited: true, nextCursor: 'next' }),
      'POST',
      EMPTY_FILTERS,
      null,
    ),
  ).toBeNull();
});
it('server action exact native200 justified request; invalid tri-state/type/filter/cursor never broadens', async () => {
  const invalid = [
    { ...EMPTY_FILTERS, openCase: 'maybe' },
    { ...EMPTY_FILTERS, labelled: true },
    { ...EMPTY_FILTERS, state: 0 },
    null,
  ];
  for (const f of invalid)
    expect(await browseContent('POST', f as BrowseFilters, null, reason)).toHaveProperty('error');
  expect(await browseContent('MESSAGE', EMPTY_FILTERS, null, reason)).toHaveProperty('error');
  expect(await browseContent('POST', EMPTY_FILTERS, 'bad!', reason)).toHaveProperty('error');
  expect(await browseContent('POST', EMPTY_FILTERS, null, 'short')).toHaveProperty('error');
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce(receipt([row]));
  expect(await browseContent('POST', EMPTY_FILTERS, null, reason)).toHaveProperty('page');
  expect(vi.mocked(api).mock.calls[0]).toEqual([
    '/api/v1/moderation/content/POST?limit=25',
    { justification: reason, expectedStatus: 200, cache: 'no-store' },
  ]);
});
it('native denied/malformed/unavailable cannot return raw or stale page', async () => {
  vi.mocked(api)
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'Denied'),
    )
    .mockResolvedValueOnce(receipt([{ ...row, ownerId: 'bad' }]))
    .mockRejectedValueOnce(new Error('Synthetic outage'));
  for (let i = 0; i < 3; i++) {
    const result = await browseContent('POST', EMPTY_FILTERS, null, reason);
    expect(result).not.toHaveProperty('page');
    expect(result).toHaveProperty('error');
  }
});
