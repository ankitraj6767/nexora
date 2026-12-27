import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { changeArchive, readArchiveCurrent } from './archive-actions';
import { archiveSnapshot, checkedArchivePage } from './archive-receipt';
import { readOwnArchive } from './archive-list-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = '00000000-0000-4000-8000-000000000003',
  owner = '00000000-0000-4000-8000-000000000001',
  asset = '00000000-0000-4000-8000-000000000002';
const native = {
  id,
  authorId: owner,
  isOwn: true,
  state: 'PUBLISHED',
  pendingApproval: false,
  kind: 'IMAGE',
  body: 'Synthetic personal caption',
  audience: 'PRIVATE',
  media: [{ id: asset, url: 'https://example.invalid/withheld' }],
  createdAt: '2026-12-27T00:00:00Z',
};
const archived = { ...native, archivedAt: '2026-12-27T00:01:00Z' };
const before = archiveSnapshot(native, owner, id),
  after = archiveSnapshot(archived, owner, id);
if (!before || !after) throw Error('fixture snapshot');
beforeEach(() => vi.resetAllMocks());
function preflight(raw: unknown = native, actor = owner) {
  vi.mocked(api).mockResolvedValueOnce({ userId: actor, isSelf: true }).mockResolvedValueOnce(raw);
}
it('exact owned archive and independent current receipt preserve original audience and media IDs', async () => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(archived).mockResolvedValueOnce(archived);
  expect((await changeArchive(before, 'archive')).snapshot).toEqual(after);
  expect(api).toHaveBeenNthCalledWith(3, '/api/v1/posts/' + id + '/archive', {
    method: 'PUT',
    expectedStatus: 200,
  });
  expect(api).toHaveBeenNthCalledWith(4, '/api/v1/posts/' + id, {
    method: 'GET',
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(api).toHaveBeenCalledTimes(4);
});
it('restore only exact own archived snapshot to its original audience, no delete-post route', async () => {
  preflight(archived);
  vi.mocked(api).mockResolvedValueOnce(native).mockResolvedValueOnce(native);
  expect((await changeArchive(after, 'restore')).snapshot).toEqual(before);
  expect(api).toHaveBeenNthCalledWith(3, '/api/v1/posts/' + id + '/archive', {
    method: 'DELETE',
    expectedStatus: 200,
  });
  expect(api).toHaveBeenCalledTimes(4);
});
it.each([
  { ...archived, communityId: asset },
  { ...archived, communityRemoval: { reason: 'SYNTHETIC' } },
  { ...archived, authorPage: { pageId: asset }, authorId: null },
  { ...archived, audience: 'PUBLIC' },
  { ...archived, media: [] },
  { ...archived, archivedAt: '2026-12-27T00:02:00Z' },
])('current scope or baseline changed, no mutation %j', async (raw) => {
  preflight(raw);
  expect((await changeArchive(after, 'restore')).refresh).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
});
it('wrong actor and already desired state do not mutate', async () => {
  preflight(archived, asset);
  expect((await changeArchive(after, 'restore')).refresh).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
  vi.resetAllMocks();
  expect((await changeArchive(after, 'archive')).refresh).toBe(true);
  expect(api).not.toHaveBeenCalled();
});
it('uncertain write or mismatched independent read never auto replays; baseline permits read-only review', async () => {
  preflight();
  vi.mocked(api)
    .mockResolvedValueOnce(archived)
    .mockResolvedValueOnce({ ...archived, audience: 'PUBLIC' });
  const result = await changeArchive(before, 'archive');
  expect(result).toMatchObject({ check: true, baseline: before });
  expect(api).toHaveBeenCalledTimes(4);
  expect(vi.mocked(api).mock.calls.filter(([, opts]) => opts?.method === 'PUT')).toHaveLength(1);
  preflight(archived);
  expect((await readArchiveCurrent(id)).snapshot).toEqual(after);
});
it('native transport ambiguity remains review-only while definite denial stays readable', async () => {
  preflight();
  vi.mocked(api).mockRejectedValueOnce(Error('Synthetic transport'));
  expect((await changeArchive(before, 'archive')).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  preflight();
  vi.mocked(api).mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'));
  expect((await changeArchive(before, 'archive')).error).toBe('Denied');
  expect(api).toHaveBeenCalledTimes(3);
});
it('archive list exact scoped metadata and no restore on community-removed or page byline', () => {
  const page = { items: [archived], nextCursor: 'opaque.next', totalCount: null };
  const selected = checkedArchivePage(page, owner);
  expect(selected?.items[0]?.restoreTarget).toEqual(after);
  expect(JSON.stringify(selected)).not.toContain('example.invalid');
  expect(
    checkedArchivePage(
      {
        ...page,
        items: [{ ...archived, communityId: asset, communityRemoval: { reason: 'SYNTHETIC' } }],
      },
      owner,
    )?.items[0]?.restoreTarget,
  ).toBeUndefined();
  expect(
    checkedArchivePage(
      { ...page, items: [{ ...archived, authorId: null, authorPage: { pageId: asset } }] },
      owner,
    )?.items[0]?.restoreTarget,
  ).toBeUndefined();
  expect(
    checkedArchivePage({ ...page, items: [{ ...archived, authorId: asset }] }, owner),
  ).toBeNull();
  expect(checkedArchivePage({ ...page, items: [native] }, owner)).toBeNull();
  expect(checkedArchivePage(page, owner, 'opaque.next')).toBeNull();
});
it('exact actor-owned signed cursor read, valid empty continuation and malformed selection no request', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner, isSelf: true })
    .mockResolvedValueOnce({ items: [], nextCursor: 'opaque.next', totalCount: null });
  expect(await readOwnArchive('opaque.current')).toEqual({
    status: 'ready',
    items: [],
    nextCursor: 'opaque.next',
  });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/posts/archived?limit=20&cursor=opaque.current', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(await readOwnArchive(['opaque.current'])).toEqual({ status: 'invalid' });
  expect(api).toHaveBeenCalledTimes(2);
});

it('actual native archive timestamp is projected before PostgreSQL microsecond rounding', async () => {
  preflight();
  const written = { ...native, archivedAt: '2026-12-27T22:56:38.327415048Z' };
  const durable = { ...native, archivedAt: '2026-12-27T22:56:38.327415Z' };
  vi.mocked(api).mockResolvedValueOnce(written).mockResolvedValueOnce(durable);
  expect((await changeArchive(before, 'archive')).snapshot).toEqual(
    archiveSnapshot(durable, owner, id),
  );
  expect(api).toHaveBeenCalledTimes(4);
});
it('wrong adjacent archive timestamp remains unknown; preflight does not round stale snapshots', async () => {
  preflight();
  const written = { ...native, archivedAt: '2026-12-27T22:56:38.327415048Z' };
  const different = { ...native, archivedAt: '2026-12-27T22:56:38.327416Z' };
  vi.mocked(api).mockResolvedValueOnce(written).mockResolvedValueOnce(different);
  expect((await changeArchive(before, 'archive')).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(4);
  vi.resetAllMocks();
  const target = archiveSnapshot(written, owner, id);
  if (!target) throw Error('synthetic target');
  preflight({ ...native, archivedAt: '2026-12-27T22:56:38.327415Z' });
  expect((await changeArchive(target, 'restore')).refresh).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
});
