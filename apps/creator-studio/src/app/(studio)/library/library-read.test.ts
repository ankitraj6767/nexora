import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedLibraryPage, readLibrary } from './library-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '00000000-0000-4000-8000-000000000001';
const id = '00000000-0000-4000-8000-000000000002';
const other = '00000000-0000-4000-8000-000000000003';
const row = {
  media: { id, kind: 'IMAGE', status: 'READY', altText: 'Synthetic file', renditions: [] },
  attachedToType: null,
  attachedToId: null,
  byteSize: 1024,
  createdAt: '2026-12-26T00:00:00.123456Z',
};
const page = { items: [row], nextCursor: 'older_cursor', totalCount: null };
const read = { expectedStatus: 200, cache: 'no-store' };
beforeEach(() => vi.resetAllMocks());
it('native exact current own profile then actor-scoped library page preserves attachment state and cursor', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: owner, isSelf: true }).mockResolvedValueOnce(page);
  expect(await readLibrary('current_cursor')).toEqual({
    status: 'ready',
    ownerId: owner,
    page: {
      items: [
        {
          media: row.media,
          byteSize: row.byteSize,
          createdAt: row.createdAt,
        },
      ],
      nextCursor: page.nextCursor,
    },
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/media/mine?limit=24&cursor=current_cursor', read);
});
it('exact attachment pair preserves actual claiming post and rejects missing type/id', () => {
  expect(
    checkedLibraryPage({ items: [{ ...row, attachedToType: 'POST', attachedToId: other }] })
      ?.items[0],
  ).toMatchObject({ attachedToType: 'POST', attachedToId: other });
  expect(checkedLibraryPage({ items: [{ ...row, attachedToType: 'POST' }] })).toBeNull();
  expect(checkedLibraryPage({ items: [{ ...row, attachedToId: other }] })).toBeNull();
});
it('newest first and descending id for exact instant; no duplicate asset', () => {
  const newer = {
    ...row,
    media: { ...row.media, id: other },
    createdAt: '2026-12-26T00:00:00.123457Z',
  };
  expect(checkedLibraryPage({ items: [newer, row] })?.items.map((x) => x.media.id)).toEqual([
    other,
    id,
  ]);
  expect(checkedLibraryPage({ items: [row, newer] })).toBeNull();
  expect(
    checkedLibraryPage({ items: [{ ...newer, createdAt: row.createdAt }, row] })?.items,
  ).toHaveLength(2);
  expect(checkedLibraryPage({ items: [row, { ...newer, createdAt: row.createdAt }] })).toBeNull();
  expect(checkedLibraryPage({ items: [row, row] })).toBeNull();
});
it('only unexpired native http(s) rendition links are eligible; retains exact asset even when a link expired', () => {
  const rendition = {
    variant: 'THUMB',
    url: 'https://synthetic.example/photo?signature=fixture',
    expiresAt: '2026-12-26T00:05:00Z',
  };
  const next = {
    ...row,
    media: {
      ...row.media,
      renditions: [
        rendition,
        { ...rendition, variant: 'SMALL', expiresAt: '2026-12-25T23:59:00Z' },
        { ...rendition, variant: 'MEDIUM', url: 'javascript:synthetic' },
        { ...rendition, variant: 'LARGE', url: 'https://user@synthetic.example/photo' },
      ],
    },
  };
  expect(
    checkedLibraryPage({ items: [next] }, Date.parse('2026-12-26T00:00:00Z'))?.items[0]?.media
      .renditions,
  ).toEqual([rendition]);
});
it.each([
  null,
  { items: [{ ...row, media: null }] },
  { items: [{ ...row, media: { ...row.media, status: 'UNKNOWN' } }] },
  { items: [{ ...row, media: { ...row.media, kind: 'CAPTION' } }] },
  { items: [{ ...row, media: { ...row.media, altText: 42 } }] },
  { items: [{ ...row, media: { ...row.media, status: 'PROCESSING', renditions: [{}] } }] },
  { items: [{ ...row, media: { ...row.media, failureCode: 'BAD' } }] },
  { items: [{ ...row, byteSize: -1 }] },
  { items: [{ ...row, createdAt: '2026-02-30T00:00:00Z' }] },
  { items: [{ ...row, attachedToType: 'MYSTERY', attachedToId: other }] },
  { items: [row], nextCursor: 'bad/path' },
  { items: [row], totalCount: 0 },
])('malformed page or asset is not a usable receipt %j', (raw) =>
  expect(checkedLibraryPage(raw)).toBeNull(),
);
it('valid processing and failed assets remain honestly visible', () => {
  expect(
    checkedLibraryPage({ items: [{ ...row, media: { ...row.media, status: 'PROCESSING' } }] })
      ?.items[0]?.media.status,
  ).toBe('PROCESSING');
  expect(
    checkedLibraryPage({
      items: [{ ...row, media: { ...row.media, status: 'FAILED', failureCode: 'SCAN_FAILED' } }],
    })?.items[0]?.media.failureCode,
  ).toBe('SCAN_FAILED');
});
it('invalid cursor/identity prevents list, native403 denied versus cursor expiry or ambiguous read', async () => {
  expect((await readLibrary('bad/path')).status).toBe('unavailable');
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce({ userId: owner, isSelf: false });
  expect((await readLibrary(undefined)).status).toBe('unavailable');
  expect(api).toHaveBeenCalledOnce();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner, isSelf: true })
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
    );
  expect((await readLibrary(undefined)).status).toBe('denied');
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner, isSelf: true })
    .mockRejectedValueOnce(
      new ApiError(400, { error: { code: 'INVALID_CURSOR', message: 'Invalid' } }, ''),
    );
  expect((await readLibrary('stale_cursor')).status).toBe('unavailable');
});
it('real empty, deleted-between-reads empty with continuation, and repetition distinct', async () => {
  expect(checkedLibraryPage({ items: [], nextCursor: null })).toEqual({
    items: [],
    nextCursor: null,
  });
  expect(checkedLibraryPage({ items: [], nextCursor: 'older_cursor' })).toEqual({
    items: [],
    nextCursor: 'older_cursor',
  });
  vi.mocked(api).mockResolvedValueOnce({ userId: owner, isSelf: true }).mockResolvedValueOnce(page);
  expect((await readLibrary('older_cursor')).status).toBe('unavailable');
});
