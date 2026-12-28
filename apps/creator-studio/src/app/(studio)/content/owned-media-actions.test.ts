import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { createPost, loadOwnedPostMedia } from './actions';
import { activeOwnedThumbnail, nextOwnedThumbnailExpiry, parseOwnedMediaPage } from './owned-media';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const USER = '00000000-0000-4000-8000-000000000001';
const PAGE = '00000000-0000-4000-8000-000000000002';
const POST = '00000000-0000-4000-8000-000000000003';
const IMAGE = '00000000-0000-4000-8000-000000000010';
const VIDEO = '00000000-0000-4000-8000-000000000011';
const OTHER = '00000000-0000-4000-8000-000000000012';
const WHEN = '2040-12-13T12:00:00.000Z';
const profile = { userId: USER, isSelf: true };
const row = (id: string, kind = 'IMAGE', state = 'READY') => ({
  media: { id, kind, status: state },
  createdAt: '2026-12-25T12:00:00Z',
  attachedToType: null,
  attachedToId: null,
});
const firstPage = { items: [row(IMAGE)], nextCursor: 'older-page' };
const olderPage = { items: [row(VIDEO, 'VIDEO')], nextCursor: null };
const receipt = {
  id: POST,
  isOwn: true,
  authorId: USER,
  body: null,
  audience: 'PRIVATE',
  state: 'PUBLISHED',
  media: [{ id: IMAGE }, { id: VIDEO }],
};
const read = { method: 'GET', cache: 'no-store', expectedStatus: 200 };

function form(
  selections: { id: string; cursor?: string }[] = [
    { id: IMAGE, cursor: '' },
    { id: VIDEO, cursor: 'older-page' },
  ],
  overrides: Record<string, string> = {},
) {
  const data = new FormData();
  for (const [key, value] of Object.entries({
    draftOwner: USER,
    publicationIdentity: 'personal',
    publicationIntent: 'now',
    audience: 'PRIVATE',
    ...overrides,
  }))
    data.set(key, value);
  for (const selection of selections) {
    data.append('mediaAssetIds', selection.id);
    if (selection.cursor !== undefined)
      data.append(`mediaCursor:${selection.id}`, selection.cursor);
  }
  return data;
}

beforeEach(() => vi.resetAllMocks());

function preparePages() {
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockResolvedValueOnce({ mediaPerPostMax: 10 })
    .mockResolvedValueOnce(firstPage)
    .mockResolvedValueOnce(olderPage);
}

describe('owner-only library selection', () => {
  it('filters exactly READY unattached supported assets, never another attachment or non-preview protocol', async () => {
    const image = {
      ...row(IMAGE),
      media: {
        ...row(IMAGE).media,
        altText: 'Synthetic description',
        renditions: [
          { variant: 'THUMB', url: 'javascript:alert(1)' },
          {
            variant: 'SMALL',
            url: 'https://storage.example.test/signed',
            contentType: 'image/jpeg',
            expiresAt: '2040-01-01T00:00:00Z',
          },
        ],
      },
    };
    vi.mocked(api)
      .mockResolvedValueOnce(profile)
      .mockResolvedValueOnce({
        items: [
          image,
          { ...row(OTHER), attachedToType: 'POST', attachedToId: POST },
          row(OTHER, 'IMAGE', 'PROCESSING'),
          row(OTHER, 'IMAGE', 'REJECTED'),
          row(OTHER, 'AUDIO'),
          row('not-a-uuid'),
          row(VIDEO, 'VIDEO'),
          row(IMAGE),
        ],
        nextCursor: 'older-page',
      });
    const result = await loadOwnedPostMedia(USER);
    expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
    expect(api).toHaveBeenNthCalledWith(2, '/api/v1/media/mine?limit=48', read);
    expect(result.ownerId).toBe(USER);
    expect(result.page?.choices).toEqual([
      {
        assetId: IMAGE,
        kind: 'IMAGE',
        sourceCursor: null,
        createdAt: '2026-12-25T12:00:00Z',
        altText: 'Synthetic description',
        thumbnail: 'https://storage.example.test/signed',
        thumbnailExpiresAt: '2040-01-01T00:00:00Z',
      },
      { assetId: VIDEO, kind: 'VIDEO', sourceCursor: null, createdAt: '2026-12-25T12:00:00Z' },
    ]);
    expect(result.page?.nextCursor).toBe('older-page');
  });

  it('passes a signed library cursor through a bounded read, not a client-selected owner', async () => {
    vi.mocked(api).mockResolvedValueOnce(profile).mockResolvedValueOnce(olderPage);
    expect((await loadOwnedPostMedia(USER, 'older-page')).page?.choices[0]?.sourceCursor).toBe(
      'older-page',
    );
    expect(api).toHaveBeenNthCalledWith(2, '/api/v1/media/mine?limit=48&cursor=older-page', read);
    expect(
      parseOwnedMediaPage({ ...olderPage, nextCursor: 'older-page' }, 'older-page'),
    ).toBeNull();
  });

  it('does not request an empty or unbounded cursor', async () => {
    expect((await loadOwnedPostMedia(USER, '')).error).toBeTruthy();
    expect((await loadOwnedPostMedia(USER, 'x'.repeat(4097))).error).toBeTruthy();
    expect(api).not.toHaveBeenCalled();
  });
});

describe('creator media post write and exact receipt', () => {
  it('publishes a media-only personal post with exact ordered ready assets from multiple owned pages', async () => {
    preparePages();
    vi.mocked(api).mockResolvedValueOnce(receipt);
    expect(await createPost({}, form())).toEqual({ createdId: POST });
    expect(api).toHaveBeenNthCalledWith(2, '/api/v1/meta/config', { anonymous: true });
    expect(api).toHaveBeenNthCalledWith(3, '/api/v1/media/mine?limit=48', read);
    expect(api).toHaveBeenNthCalledWith(4, '/api/v1/media/mine?limit=48&cursor=older-page', read);
    expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
    expect(api).toHaveBeenNthCalledWith(5, '/api/v1/posts', {
      method: 'POST',
      expectedStatus: 201,
      body: { audience: 'PRIVATE', mediaAssetIds: [IMAGE, VIDEO] },
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('supports selected media on a public page post without personal audience or operator receipt', async () => {
    preparePages();
    vi.mocked(api).mockResolvedValueOnce({
      ...receipt,
      authorId: null,
      authorPage: { pageId: PAGE },
      audience: 'PUBLIC',
    });
    expect(
      await createPost(
        {},
        form(undefined, {
          publicationIdentity: 'page',
          authorPageId: PAGE,
        }),
      ),
    ).toEqual({ createdId: POST });
    expect(api).toHaveBeenNthCalledWith(5, '/api/v1/posts', {
      method: 'POST',
      expectedStatus: 201,
      body: { authorPageId: PAGE, mediaAssetIds: [IMAGE, VIDEO] },
    });
  });

  it('supports a private scheduled media-only creation with the exact instant', async () => {
    preparePages();
    vi.mocked(api).mockResolvedValueOnce({
      ...receipt,
      state: 'SCHEDULED',
      scheduledFor: WHEN,
    });
    expect(
      await createPost(
        {},
        form(undefined, {
          publicationIntent: 'later',
          scheduledFor: WHEN,
        }),
      ),
    ).toEqual({ createdId: POST, scheduledFor: WHEN });
    expect(api).toHaveBeenNthCalledWith(5, '/api/v1/posts', {
      method: 'POST',
      expectedStatus: 201,
      body: { audience: 'PRIVATE', mediaAssetIds: [IMAGE, VIDEO], scheduledFor: WHEN },
    });
  });

  it.each([
    {
      selected: [
        { id: IMAGE, cursor: '' },
        { id: IMAGE, cursor: '' },
      ],
    },
    { selected: [{ id: 'invalid', cursor: '' }] },
    { selected: [{ id: IMAGE }] },
    { selected: [{ id: IMAGE, cursor: 'x'.repeat(4097) }] },
  ])(
    'rejects malformed, duplicate or missing provenance before any API call (%s)',
    async ({ selected }) => {
      expect((await createPost({}, form(selected))).error).toBeTruthy();
      expect(api).not.toHaveBeenCalled();
    },
  );

  it('enforces the actual current configured count and rejects excess assets without a write', async () => {
    vi.mocked(api).mockResolvedValueOnce(profile).mockResolvedValueOnce({ mediaPerPostMax: 1 });
    expect((await createPost({}, form())).error).toContain('no more than 1');
    expect(api).toHaveBeenNthCalledWith(2, '/api/v1/meta/config', { anonymous: true });
  });

  it.each([
    { items: [], nextCursor: null },
    { items: [{ ...row(IMAGE), attachedToType: 'POST', attachedToId: POST }], nextCursor: null },
    { items: [row(IMAGE, 'IMAGE', 'PROCESSING')], nextCursor: null },
    { items: [row(OTHER)], nextCursor: null },
  ])(
    'refuses a stale, processing, attached or non-owned selection before publishing (%s)',
    async (page) => {
      vi.mocked(api)
        .mockResolvedValueOnce(profile)
        .mockResolvedValueOnce({ mediaPerPostMax: 10 })
        .mockResolvedValueOnce(page);
      const result = await createPost({}, form([{ id: IMAGE, cursor: '' }]));
      expect(result.error).toContain('No post was attempted');
      expect(result.unconfirmed).toBeUndefined();
      expect(api).toHaveBeenCalledTimes(3);
      expect(revalidatePath).not.toHaveBeenCalled();
    },
  );

  it('preserves draft when the selected signed page cannot be revalidated', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce(profile)
      .mockResolvedValueOnce({ mediaPerPostMax: 10 })
      .mockRejectedValueOnce(new ApiError(400, undefined, 'Invalid cursor'));
    expect((await createPost({}, form([{ id: VIDEO, cursor: 'stale-page' }]))).error).toContain(
      'no post was attempted',
    );
    expect(api).toHaveBeenCalledTimes(3);
  });

  it.each([
    { ...receipt, media: [{ id: IMAGE }] },
    { ...receipt, media: [{ id: VIDEO }, { id: IMAGE }] },
    { ...receipt, media: [{ id: IMAGE }, { id: OTHER }] },
    { ...receipt, media: null },
  ])('does not acknowledge omitted, unexpected or reordered media (%s)', async (response) => {
    preparePages();
    vi.mocked(api).mockResolvedValueOnce(response);
    const result = await createPost({}, form());
    expect(result.unconfirmed).toBe(true);
    expect(result.createdId).toBeUndefined();
    expect(await createPost(result, form())).toEqual(result);
    expect(api).toHaveBeenCalledTimes(5);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

it('sends the deliberately reordered attachment sequence and confirms only the same ordered receipt', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockResolvedValueOnce({ mediaPerPostMax: 10 })
    .mockResolvedValueOnce(olderPage)
    .mockResolvedValueOnce(firstPage)
    .mockResolvedValueOnce({ ...receipt, media: [{ id: VIDEO }, { id: IMAGE }] });
  expect(
    await createPost(
      {},
      form([
        { id: VIDEO, cursor: 'older-page' },
        { id: IMAGE, cursor: '' },
      ]),
    ),
  ).toEqual({ createdId: POST });
  expect(api).toHaveBeenNthCalledWith(5, '/api/v1/posts', {
    method: 'POST',
    expectedStatus: 201,
    body: { audience: 'PRIVATE', mediaAssetIds: [VIDEO, IMAGE] },
  });
});

it('exact current native thumbnail kind, static MIME, expiry and safe URL; invalid asset preview never removes eligible choice', () => {
  const now = Date.parse('2026-12-25T12:00:00Z'),
    expiry = '2026-12-25T12:01:00Z';
  const good = {
    variant: 'THUMB',
    url: 'https://storage.example.test/synthetic',
    contentType: 'image/jpeg',
    expiresAt: expiry,
  };
  const pick = (kind: string, renditions: unknown[]) =>
    parseOwnedMediaPage(
      {
        items: [{ ...row(IMAGE, kind), media: { ...row(IMAGE, kind).media, renditions } }],
        nextCursor: null,
      },
      null,
      now,
    )?.choices[0];
  const image = pick('IMAGE', [good]);
  expect(image?.thumbnail).toBe(good.url);
  if (!image) throw Error('synthetic choice');
  expect(activeOwnedThumbnail(image, now)).toBe(good.url);
  expect(activeOwnedThumbnail(image, Date.parse(expiry))).toBeUndefined();
  expect(nextOwnedThumbnailExpiry([image], now)).toBe(Date.parse(expiry));
  expect(nextOwnedThumbnailExpiry([image], Date.parse(expiry))).toBeNull();
  for (const bad of [
    { ...good, contentType: 'text/html' },
    { ...good, contentType: 'image/gif' },
    { ...good, expiresAt: '2026-12-25T11:59:00Z' },
    { ...good, expiresAt: '2026-02-31T12:00:00Z' },
    { ...good, url: 'https://synthetic:credential@example.invalid/a' },
    { ...good, url: 'https://example.invalid/a#fragment' },
    { ...good, url: 'https://example.invalid/a b' },
    { ...good, url: 'data:image/png;base64,synthetic' },
    { ...good, expiresAt: undefined },
  ]) {
    const choice = pick('GIF', [bad]);
    expect(choice?.assetId).toBe(IMAGE);
    expect(choice?.thumbnail).toBeUndefined();
  }
  expect(pick('VIDEO', [good])?.thumbnail).toBeUndefined();
  expect(pick('VIDEO', [{ ...good, variant: 'POSTER' }])?.thumbnail).toBe(good.url);
  expect(pick('IMAGE', [{ ...good, variant: 'POSTER' }])?.thumbnail).toBeUndefined();
});

it('media page read requires exact current draft actor; changed or unconfirmed identity retires without media query', async () => {
  expect((await loadOwnedPostMedia('not-a-uuid')).retired).toBe(true);
  expect(api).not.toHaveBeenCalled();
  for (const actor of [
    { ...profile, userId: OTHER },
    { ...profile, isSelf: false },
    { userId: USER },
  ]) {
    vi.mocked(api).mockResolvedValueOnce(actor);
    expect((await loadOwnedPostMedia(USER, 'older-page')).retired).toBe(true);
  }
  expect(api).toHaveBeenCalledTimes(3);
  expect(vi.mocked(api).mock.calls.every(([path]) => path === '/api/v1/users/me')).toBe(true);
});
