import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  checkedManagedPagesList,
  checkedManagedPage,
  readOwnScope,
  readManagedPages,
  readOwnManagedPages,
} from './managed-pages-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const actor = '00000000-0000-4000-8000-000000000001';
const id = '00000000-0000-4000-8000-000000000002';
const other = '00000000-0000-4000-8000-000000000003';
const page = {
  id,
  ownerUserId: actor,
  name: 'Synthetic page',
  slug: 'synthetic-page',
  category: 'Business',
  state: 'DRAFT',
  verified: false,
  followerCount: 3,
  viewerRole: 'ADMIN',
  viewerFollows: false,
  canPublish: false,
  createdAt: '2026-12-26T00:00:00Z',
};
const scope = { userId: actor, isSelf: true, followerCount: 2 };
const read = { expectedStatus: 200, cache: 'no-store' };
beforeEach(() => vi.resetAllMocks());
it('native exact current actor and bounded50 actual Page.last list, includes draft and current role', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(scope)
    .mockResolvedValueOnce({ items: [page], nextCursor: null, totalCount: null });
  expect(await readOwnManagedPages()).toEqual({
    status: 'ready',
    value: {
      items: [
        {
          id,
          name: page.name,
          slug: page.slug,
          state: 'DRAFT',
          verified: false,
          followerCount: 3,
          createdAt: page.createdAt,
          viewerRole: 'ADMIN',
        },
      ],
      nextCursor: null,
    },
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/pages/mine?limit=50', read);
});
it.each([
  { ...page, id: 'bad' },
  { ...page, slug: 'bad/path' },
  { ...page, viewerRole: 'OWNER' },
  { ...page, viewerRole: null },
  { ...page, viewerRole: 'EDITOR' },
  { ...page, state: 'PUBLISHED', canPublish: 'true' },
  { ...page, verified: 'false' },
  { ...page, followerCount: '3' },
  { ...page, followerCount: -1 },
  { ...page, createdAt: '2026-02-30T00:00:00Z' },
])('malformed page/current-role row unavailable not fabricated target or count %j', (raw) =>
  expect(checkedManagedPagesList({ items: [raw] }, actor)).toBeNull(),
);
it('current editor/analyst legitimate when not owner; public no-role row never management link', () => {
  expect(
    checkedManagedPagesList(
      {
        items: [
          { ...page, ownerUserId: other, viewerRole: 'EDITOR' },
          { ...page, id: other, ownerUserId: other, viewerRole: 'ANALYST' },
        ],
      },
      actor,
    )?.map((p) => p.viewerRole),
  ).toEqual(['EDITOR', 'ANALYST']);
  expect(
    checkedManagedPagesList(
      { items: [{ ...page, ownerUserId: other, state: 'PUBLISHED', viewerRole: null }] },
      actor,
    ),
  ).toBeNull();
});
it('invalid continuation, duplicates and cap are not valid native bounded list; actual empty valid', () => {
  expect(checkedManagedPagesList({ items: [page], nextCursor: 'not/native' }, actor)).toBeNull();
  expect(checkedManagedPagesList({ items: [page, page] }, actor)).toBeNull();
  expect(
    checkedManagedPagesList({ items: Array.from({ length: 51 }, () => page) }, actor),
  ).toBeNull();
  expect(checkedManagedPagesList({ items: [], nextCursor: null }, actor)).toEqual([]);
});
it('follower count exact zero vs unknown, identity and permission native distinct', async () => {
  vi.mocked(api).mockResolvedValueOnce({ ...scope, followerCount: 0 });
  expect(await readOwnScope()).toEqual({ status: 'ready', value: { actor, followers: 0 } });
  vi.mocked(api).mockResolvedValueOnce({ ...scope, followerCount: '2' });
  expect(await readOwnScope()).toEqual({ status: 'ready', value: { actor, followers: null } });
  vi.mocked(api).mockResolvedValueOnce({ ...scope, isSelf: false });
  expect(await readOwnScope()).toEqual({ status: 'unavailable' });
});
it('wrong actor read skipped and native page denied/unavailable distinct from actual empty', async () => {
  expect(await readManagedPages('bad')).toEqual({ status: 'unavailable' });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
  );
  expect(await readManagedPages(actor)).toEqual({ status: 'denied' });
  vi.mocked(api).mockResolvedValueOnce({ items: [{}] });
  expect(await readManagedPages(actor)).toEqual({ status: 'unavailable' });
  vi.mocked(api).mockResolvedValueOnce({ items: [], nextCursor: null });
  expect(await readManagedPages(actor)).toEqual({ status: 'ready', value: [] });
});

it('native continuation is accepted without interpreting it and bounded Audience keeps only returned rows', async () => {
  const raw = { items: [page], nextCursor: 'next_opaque', totalCount: null };
  expect(checkedManagedPagesList(raw, actor)).toHaveLength(1);
  expect(checkedManagedPage(raw, actor, 'next_opaque')).toBeNull();
  vi.mocked(api).mockResolvedValueOnce(scope).mockResolvedValueOnce(raw);
  const result = await readOwnManagedPages('previous_opaque');
  expect(result.status).toBe('ready');
  if (result.status === 'ready') expect(result.value.nextCursor).toBe('next_opaque');
  expect(api).toHaveBeenNthCalledWith(
    2,
    '/api/v1/pages/mine?limit=50&cursor=previous_opaque',
    read,
  );
  vi.mocked(api).mockResolvedValueOnce(raw);
  expect(await readManagedPages(actor)).toMatchObject({ status: 'ready', value: [{ id }] });
  vi.mocked(api).mockReset();
  expect(await readOwnManagedPages(['x', 'y'])).toEqual({ status: 'invalid' });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api)
    .mockResolvedValueOnce(scope)
    .mockRejectedValueOnce(
      new ApiError(400, { error: { code: 'INVALID_CURSOR', message: 'Invalid' } }, ''),
    );
  expect(await readOwnManagedPages('stale_opaque')).toEqual({ status: 'invalid' });
});
