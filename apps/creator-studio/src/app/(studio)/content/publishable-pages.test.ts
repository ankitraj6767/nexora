import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedPublishablePages, readPublishablePages } from './publishable-pages';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = '00000000-0000-4000-8000-000000000001',
  other = '00000000-0000-4000-8000-000000000002';
const row = {
  pageId: id,
  name: 'Synthetic page',
  slug: 'synthetic-page',
  role: 'EDITOR',
  state: 'PUBLISHED',
  canPublish: true,
};
beforeEach(() => vi.resetAllMocks());
it('only native true, published manager or editor; native false remains false even for admin', () => {
  expect(
    checkedPublishablePages({
      pages: [row, { ...row, pageId: other, role: 'ADMIN', canPublish: false }],
    }),
  ).toEqual([{ pageId: id, name: row.name }]);
  expect(
    checkedPublishablePages({ pages: [{ ...row, role: 'ANALYST', canPublish: false }] }),
  ).toEqual([]);
});
it.each([
  { ...row, canPublish: 'true' },
  { ...row, role: 'ANALYST' },
  { ...row, state: 'DRAFT' },
  { ...row, pageId: 'bad' },
  { ...row, name: '' },
  { ...row, slug: '/' },
])('rejects inconsistent capability or identity', (bad) => {
  expect(checkedPublishablePages({ pages: [bad] })).toBeNull();
});
it('duplicate current identities are unavailable, not silently deduplicated', () => {
  expect(checkedPublishablePages({ pages: [row, row] })).toBeNull();
});
it('native exact200 current own scope and valid empty', async () => {
  expect(await readPublishablePages(null)).toEqual({ status: 'unavailable' });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce({ pages: [] });
  expect(await readPublishablePages(id)).toEqual({ status: 'ready', pages: [] });
  expect(api).toHaveBeenCalledWith('/api/v1/creators/me/dashboard?days=1', {
    expectedStatus: 200,
    cache: 'no-store',
  });
});
it('permission denial distinct from malformed receipt', async () => {
  vi.mocked(api).mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'));
  expect(await readPublishablePages(id)).toEqual({ status: 'denied' });
  vi.mocked(api).mockResolvedValueOnce({ pages: [{ ...row, canPublish: 1 }] });
  expect(await readPublishablePages(id)).toEqual({ status: 'unavailable' });
});
