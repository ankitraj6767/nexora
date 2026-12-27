import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedAccountSearch, readAccountSearch } from './account-search-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const uid = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const at = '2026-12-27T12:00:00Z';
const row = (n: number) => ({
  userId: uid(n),
  handle: 'synthetic_' + n,
  displayName: 'Synthetic ' + n,
  state: 'ACTIVE',
  ageBand: 'ADULT_18_PLUS',
  accountType: 'PERSONAL',
  region: 'ROW',
  locale: 'en-IN',
  staff: false,
  restrictedProcessing: false,
  createdAt: at,
  lastActiveAt: at,
});
beforeEach(() => vi.clearAllMocks());
it('native descending 26 lookahead renders 25 and uses last displayed ID, not hidden lookahead as before', () => {
  const rows = Array.from({ length: 26 }, (_, index) => row(100 - index));
  const result = checkedAccountSearch(rows, 'ACTIVE');
  expect(result?.items).toHaveLength(25);
  expect(result?.items.at(-1)?.userId).toBe(uid(76));
  expect(result?.nextBefore).toBe(uid(76));
  const next = checkedAccountSearch([row(75), row(74)], 'ACTIVE', uid(76));
  expect(next?.items.map((item) => item.userId)).toEqual([uid(75), uid(74)]);
  expect(next?.nextBefore).toBeNull();
});
it('genuine empty/no lookahead remains known page only, no fabricated total', () => {
  expect(checkedAccountSearch([])).toEqual({ items: [], nextBefore: null });
  const rows = Array.from({ length: 25 }, (_, index) => row(100 - index));
  expect(checkedAccountSearch(rows)?.nextBefore).toBeNull();
});
it('projects only current account search metadata, never raw contact or unrelated profile fields', () => {
  const result = checkedAccountSearch([
    { ...row(20), email: 'synthetic_hidden@example.invalid', sessionToken: 'hidden' },
  ]);
  expect(result).toMatchObject({
    items: [{ userId: uid(20), handle: 'synthetic_20', state: 'ACTIVE' }],
  });
  expect(JSON.stringify(result)).not.toContain('synthetic_hidden');
  expect(JSON.stringify(result)).not.toContain('sessionToken');
  expect(result?.items[0]).not.toHaveProperty('region');
});
it.each([
  [[row(10), row(11)], undefined, undefined, 'ascending IDs'],
  [[row(10), row(10)], undefined, undefined, 'duplicate ID'],
  [[row(10)], 'BANNED', undefined, 'wrong selected state'],
  [[row(10)], undefined, uid(10), 'repeated boundary'],
  [[row(11)], undefined, uid(10), 'outside boundary'],
  [[{ ...row(10), userId: 'bad' }], undefined, undefined, 'invalid target'],
  [[{ ...row(10), staff: 'true' }], undefined, undefined, 'unconfirmed staff flag'],
] as const)('rejects malformed selected page %s %s %s %s', (raw, state, before, label) =>
  expect(checkedAccountSearch(raw, state, before), label).toBeNull(),
);
it('requires valid term/state/before and never broadens invalid state/cursor', async () => {
  expect(await readAccountSearch('x')).toMatchObject({ status: 'error' });
  expect(await readAccountSearch('synthetic', 'UNKNOWN')).toMatchObject({ status: 'error' });
  expect(await readAccountSearch('synthetic', 'ACTIVE', 'bad')).toMatchObject({ status: 'error' });
  expect(api).not.toHaveBeenCalled();
});
it('sends exact literal native query/filter/before with bounded lookahead, no unfiltered fallback', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce([row(8)])
    .mockResolvedValueOnce([row(10)]);
  expect(await readAccountSearch('%_', 'ACTIVE', uid(9))).toMatchObject({
    status: 'ok',
    data: { items: [{ userId: uid(8) }] },
  });
  expect(api).toHaveBeenCalledWith(
    '/api/v1/admin/users?q=%25_&state=ACTIVE&before=' + uid(9) + '&limit=26',
    { expectedStatus: 200, cache: 'no-store' },
  );
  expect(await readAccountSearch('%_', 'ACTIVE', uid(9))).toMatchObject({ status: 'error' });
});
it('native denial/unavailable not fake empty', async () => {
  vi.mocked(api)
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'Denied'),
    )
    .mockRejectedValueOnce(new Error('Synthetic outage'));
  expect(await readAccountSearch('synthetic')).toEqual({ status: 'forbidden' });
  expect(await readAccountSearch('synthetic')).toMatchObject({ status: 'error' });
});
