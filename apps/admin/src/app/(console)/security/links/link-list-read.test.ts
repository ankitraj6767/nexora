import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedLinkFilters, checkedLinkList, readLinkList } from './link-list-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const a = '00000000-0000-4000-8000-000000000001';
const b = '00000000-0000-4000-8000-000000000002';
const creator = '00000000-0000-4000-8000-000000000003';
const row = {
  id: b,
  domain: 'synthetic.example',
  verdict: 'BLOCKED',
  reason: 'Synthetic note',
  createdBy: creator,
  createdAt: '2026-12-25T00:00:00.123456Z',
  updatedAt: '2026-12-25T00:00:00.654321Z',
  expiresAt: '2026-12-26T00:00:00Z',
};
const page = { items: [row], nextCursor: null, totalCount: null };
const filters = { verdict: 'BLOCKED' as const, q: 'synthetic' };
beforeEach(() => vi.resetAllMocks());
it('exact canonical literal filters and deliberate blank clear, native selected receipts', () => {
  expect(
    checkedLinkFilters({ verdict: ' blocked ', q: ' Synthetic ', cursor: 'opaque_123' }),
  ).toEqual({ ...filters, cursor: 'opaque_123' });
  expect(checkedLinkFilters({ verdict: '', q: '' })).toEqual({});
  expect(checkedLinkList(page, filters)).toEqual({ items: [row], nextCursor: null });
  expect(checkedLinkList({ ...page, items: [] }, filters)).toEqual({ items: [], nextCursor: null });
});
it.each([
  { verdict: ['BLOCKED', 'ALLOWED'] },
  { verdict: 'unknown' },
  { q: ['a', 'b'] },
  { q: 'x'.repeat(254) },
  { cursor: '' },
  { cursor: 'bad/path' },
  { cursor: ['opaque'] },
])('invalid selector never broadens %j', (raw) => {
  expect(checkedLinkFilters(raw)).toBeNull();
});
it('valid native millisecond tie order uses UUID rather than full displayed timestamp', () => {
  const first = { ...row, createdAt: '2026-12-25T00:00:00.123100Z' };
  const second = {
    ...row,
    id: a,
    domain: 'other.synthetic.example',
    createdAt: '2026-12-25T00:00:00.123900Z',
  };
  expect(
    checkedLinkList({ ...page, items: [first, second] }, filters)?.items.map((r) => r.id),
  ).toEqual([b, a]);
  expect(checkedLinkList({ ...page, items: [second, first] }, filters)).toBeNull();
});
it.each([
  { items: [{ ...row, verdict: 'ALLOWED' }] },
  { items: [{ ...row, verdict: 'UNKNOWN' }] },
  { items: [{ ...row, domain: 'different.example' }] },
  { items: [{ ...row, createdBy: 'invalid' }] },
  { items: [{ ...row, createdAt: '2026-02-30T00:00:00Z' }] },
  { items: [{ ...row, updatedAt: '2026-12-24T00:00:00Z' }] },
  { items: [{ ...row, expiresAt: 'invalid' }] },
  { items: [{ ...row, reason: ' ' }] },
  { items: [row, row] },
  { items: [row, { ...row, id: a }] },
  { nextCursor: 'unexpected' },
  { items: [], nextCursor: 'unexpected' },
  { totalCount: 100 },
])('unsupported receipt yields unavailable, not entries or controls %j', (patch) => {
  expect(checkedLinkList({ ...page, ...patch }, filters)).toBeNull();
});
it('native full50 continuation exact, repeated cursor or >50 not accepted', () => {
  const items = Array.from({ length: 50 }, (_, i) => ({
    ...row,
    id: '00000000-0000-4000-8000-' + String(50 - i).padStart(12, '0'),
    domain: 'synthetic-' + i + '.example',
  }));
  expect(
    checkedLinkList({ ...page, items, nextCursor: 'next_cursor' }, filters)?.items,
  ).toHaveLength(50);
  expect(
    checkedLinkList(
      { ...page, items, nextCursor: 'same_cursor' },
      { ...filters, cursor: 'same_cursor' },
    ),
  ).toBeNull();
  expect(
    checkedLinkList(
      { ...page, items: [...items, { ...row, id: a, domain: 'synthetic-extra.example' }] },
      filters,
    ),
  ).toBeNull();
});
it('native exact read and permission refusal vs malformed receipt; no lookup', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(page)
    .mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'))
    .mockResolvedValueOnce({ ...page, totalCount: 1 });
  expect(await readLinkList(filters)).toMatchObject({ status: 'ok' });
  expect(api).toHaveBeenNthCalledWith(
    1,
    '/api/v1/admin/security/link-reputation?limit=50&verdict=BLOCKED&q=synthetic',
    { expectedStatus: 200, cache: 'no-store' },
  );
  expect(await readLinkList(filters)).toEqual({ status: 'forbidden' });
  expect(await readLinkList(filters)).toMatchObject({ status: 'error' });
  expect(await readLinkList({ ...filters, cursor: 'invalid/path' })).toMatchObject({
    status: 'error',
  });
  expect(api).toHaveBeenCalledTimes(3);
});
