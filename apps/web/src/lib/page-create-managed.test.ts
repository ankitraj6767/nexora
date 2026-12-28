import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { canonicalPageCreate, exactPageCreateReceipt } from './page-create-receipt';
import { exactManagedPages, readManagedPages } from './managed-pages';
import { createPage } from '@/app/(app)/pages-actions';
import type { PageView } from './types';
vi.mock('@/lib/api', async (real) => ({
  ...(await real<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const viewer = '11111111-1111-4111-8111-111111111111',
  pageId = '22222222-2222-4222-8222-222222222222',
  other = '33333333-3333-4333-8333-333333333333';
const draft = {
  slug: '  SYNTHETIC-PAGE ',
  name: ' Synthetic page ',
  category: ' Education ',
  description: '   ',
};
const body = { slug: 'synthetic-page', name: 'Synthetic page', category: 'Education' };
const page: PageView = {
  id: pageId,
  ...body,
  ownerUserId: viewer,
  state: 'DRAFT',
  verified: false,
  followerCount: 0,
  viewerRole: 'ADMIN',
  viewerFollows: false,
  canPublish: false,
  createdAt: '2026-12-25T00:00:00Z',
};
const actor = { userId: viewer },
  read = { expectedStatus: 200, rejectRedirect: true, noRetry: true },
  unknown = { ok: false, code: 'PAGE_CREATE_UNCONFIRMED' },
  scope = { ok: false, code: 'PAGE_CREATE_SCOPE_CHANGED' };
beforeEach(() => vi.resetAllMocks());
it('canonical native draft exact trim/lower/blank and no public publication', () => {
  expect(canonicalPageCreate(draft)).toEqual(body);
  expect(exactPageCreateReceipt(page, viewer, body)).toBe(true);
});
it.each([
  { ...draft, slug: 'ab' },
  { ...draft, slug: '-invalid' },
  { ...draft, name: ' '.repeat(5) },
  { ...draft, name: 'x'.repeat(121) },
  { ...draft, category: 'x'.repeat(49) },
  { ...draft, description: 'x'.repeat(2001) },
])('invalid native draft shape never guesses %j', (bad) =>
  expect(canonicalPageCreate(bad)).toBeNull(),
);
it('exact current owner native201 and only actual confirmed ID', async () => {
  vi.mocked(api).mockResolvedValueOnce(actor).mockResolvedValueOnce(page);
  expect(await createPage(viewer, draft)).toEqual({ ok: true, pageId });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/pages', {
    method: 'POST',
    body,
    expectedStatus: 201,
    rejectRedirect: true,
    noRetry: true,
  });
});
it.each([
  undefined,
  { ...page, id: 'bad' },
  { ...page, ownerUserId: other },
  { ...page, viewerRole: 'EDITOR' },
  { ...page, state: 'PUBLISHED' },
  { ...page, viewerFollows: true },
  { ...page, canPublish: true },
  { ...page, followerCount: 1 },
  { ...page, verified: true },
  { ...page, slug: 'other' },
  { ...page, description: 'unexpected' },
])('wrong native201 receipt never claims success or redirects %j', async (bad) => {
  vi.mocked(api).mockResolvedValueOnce(actor).mockResolvedValueOnce(bad);
  expect(await createPage(viewer, draft)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
});
it('retired actor and malformed draft cannot write', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await createPage(viewer, draft)).toEqual(scope);
  expect(api).toHaveBeenCalledTimes(1);
  vi.resetAllMocks();
  expect(await createPage(viewer, { ...draft, slug: '' })).toEqual({
    ok: false,
    code: 'PAGE_CREATE_INVALID',
  });
  expect(api).not.toHaveBeenCalled();
});
it('expected permission refusal is native denial, no inferred role; lost receipt remains unknown', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(actor)
    .mockRejectedValueOnce(new ApiError(403, undefined, 'Permission denied'));
  expect(await createPage(viewer, draft)).toMatchObject({ ok: false, error: 'Permission denied' });
  expect(api).toHaveBeenCalledTimes(2);
  vi.mocked(api).mockResolvedValueOnce(actor).mockRejectedValueOnce(new Error('lost'));
  expect(await createPage(viewer, draft)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(4);
});
const list = { items: [page], nextCursor: null, totalCount: null };
it('native roleholder rows project only explicit managed fields and signed continuation, including draft', () => {
  const items = [
    {
      id: pageId,
      name: page.name,
      slug: page.slug,
      category: page.category,
      role: 'ADMIN',
      state: 'DRAFT',
    },
  ];
  expect(exactManagedPages(list)).toEqual({ items, nextCursor: null });
  expect(exactManagedPages({ ...list, items: [] })).toEqual({ items: [], nextCursor: null });
  expect(exactManagedPages({ ...list, nextCursor: 'cursor' })).toEqual({
    items,
    nextCursor: 'cursor',
  });
  expect(exactManagedPages({ ...list, items: [], nextCursor: 'cursor' })).toEqual({
    items: [],
    nextCursor: 'cursor',
  });
});
it.each([
  null,
  {},
  { ...list, nextCursor: 'bad?cursor' },
  { ...list, totalCount: 0 },
  { ...list, items: [page, page] },
  { ...list, items: [{ ...page, viewerRole: null }] },
  { ...list, items: [{ ...page, state: 'DELETED' }] },
])('malformed managed read unavailable, not fake empty %j', (bad) =>
  expect(exactManagedPages(bad)).toBeNull(),
);
it('current actor exact mine200, no anonymous fallback or unbounded paging', async () => {
  vi.mocked(api).mockResolvedValueOnce(actor).mockResolvedValueOnce(list);
  expect(await readManagedPages(viewer)).toMatchObject({
    kind: 'ready',
    items: [{ id: pageId, state: 'DRAFT', role: 'ADMIN' }],
    nextCursor: null,
    older: false,
  });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/pages/mine?limit=50', read);
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await readManagedPages(viewer)).toEqual({ kind: 'denied' });
  expect(api).toHaveBeenCalledTimes(3);
});
it('denied native read distinct from dependency/malformed', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(actor)
    .mockRejectedValueOnce(new ApiError(403, undefined, 'Forbidden'));
  expect(await readManagedPages(viewer)).toEqual({ kind: 'denied' });
  vi.mocked(api).mockResolvedValueOnce(actor).mockRejectedValueOnce(new Error('offline'));
  expect(await readManagedPages(viewer)).toEqual({ kind: 'unavailable', retry: true });
  vi.mocked(api).mockResolvedValueOnce(actor).mockResolvedValueOnce({ items: [] });
  expect(await readManagedPages(viewer)).toEqual({ kind: 'unavailable', retry: true });
});
