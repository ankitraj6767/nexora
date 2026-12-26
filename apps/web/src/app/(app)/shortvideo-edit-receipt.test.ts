import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '@/lib/api';
import { revalidatePath } from 'next/cache';
import { editReel, deleteReel } from './shortvideo-actions';

vi.mock('@/lib/api', () => ({
  api: vi.fn(),
  ApiError: class extends Error {
    constructor(
      readonly status: number,
      _body: unknown,
      fallback: string,
    ) {
      super(fallback);
    }
    fieldMessage(field: string) {
      return field === 'altText' && this.status === 422 ? 'Alt text exceeds its limit.' : undefined;
    }
  },
}));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const itemId = '00000000-0000-4000-8000-000000000010';
const postId = '00000000-0000-4000-8000-000000000020';
const mediaId = '00000000-0000-4000-8000-000000000030';
const expectedViewerId = '00000000-0000-4000-8000-000000000040';
const another = '00000000-0000-4000-8000-000000000050';
const scope = { itemId, postId, mediaId, expectedViewerId };
const input = {
  ...scope,
  baseCaption: 'Before',
  baseAltText: 'Before alt',
  caption: ' Edited caption ',
  altText: ' Alt draft ',
};
const postPath = `/api/v1/posts/${postId}`;
const altPath = `/api/v1/media/${mediaId}/alt-text`;
const reelPath = `/api/v1/shortvideos/${itemId}`;
const asset = { id: mediaId, kind: 'VIDEO', altText: 'Before alt' };
const reel = { id: itemId, postId, authorId: expectedViewerId, media: asset, caption: 'Before' };
const post = {
  id: postId,
  body: 'Before',
  authorId: expectedViewerId,
  isOwn: true,
  state: 'PUBLISHED',
  entities: [],
  media: [asset],
  editedAt: '2026-12-25T12:00:00.000001Z',
};
const edited = { ...post, body: 'Edited caption', editedAt: '2026-12-25T12:00:00.000002Z' };
const readOptions = { expectedStatus: 200, rejectRedirect: true };
function preflight(alt = true) {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: expectedViewerId })
    .mockResolvedValueOnce(reel)
    .mockResolvedValueOnce(post);
  if (alt) vi.mocked(api).mockResolvedValueOnce(asset);
}
beforeEach(() => vi.resetAllMocks());

describe('reel edit receipts use only acknowledged owner-scoped writes', () => {
  it('returns and refreshes an exact acknowledged caption even when the alt text is rejected', async () => {
    preflight();
    vi.mocked(api)
      .mockResolvedValueOnce(edited)
      .mockRejectedValueOnce(new ApiError(422, undefined, 'Invalid alt text'));
    expect(await editReel(input)).toEqual({
      ok: false,
      error: 'Alt text exceeds its limit.',
      captionSaved: 'Edited caption',
    });
    expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', readOptions);
    expect(api).toHaveBeenNthCalledWith(2, reelPath, readOptions);
    expect(api).toHaveBeenNthCalledWith(3, postPath, readOptions);
    expect(api).toHaveBeenNthCalledWith(4, `/api/v1/media/${mediaId}`, readOptions);
    expect(api).toHaveBeenNthCalledWith(5, postPath, {
      method: 'PATCH',
      body: { body: 'Edited caption' },
      ...readOptions,
      noRetry: true,
    });
    expect(api).toHaveBeenNthCalledWith(6, altPath, {
      method: 'PATCH',
      body: { altText: 'Alt draft' },
      ...readOptions,
      noRetry: true,
    });
    expect(api).toHaveBeenCalledTimes(6);
    expect(vi.mocked(revalidatePath).mock.calls).toEqual([['/reels'], [`/p/${postId}`]]);
  });
  it('does not call a lost alt response a refusal; returns confirmed caption without automatic replay', async () => {
    preflight();
    vi.mocked(api)
      .mockResolvedValueOnce(edited)
      .mockRejectedValueOnce(new TypeError('Connection lost'));
    expect(await editReel(input)).toEqual({
      ok: false,
      error: 'reels.altTextUnconfirmed',
      unconfirmed: true,
      captionSaved: 'Edited caption',
    });
    expect(api).toHaveBeenCalledTimes(6);
    expect(revalidatePath).toHaveBeenCalledTimes(2);
  });
  it.each([
    undefined,
    { ...edited, body: 'Wrong' },
    { ...edited, id: another },
    { ...edited, editedAt: post.editedAt },
    { ...edited, authorId: another },
    { ...edited, media: [] },
  ])('unknown or mismatched caption receipt never writes alt: %j', async (bad) => {
    preflight();
    vi.mocked(api).mockResolvedValueOnce(bad);
    expect(await editReel(input)).toEqual({
      ok: false,
      error: 'reels.editUnconfirmed',
      unconfirmed: true,
    });
    expect(api).toHaveBeenCalledTimes(5);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
  it('does not acknowledge or attempt a second edit if caption response was lost', async () => {
    preflight();
    vi.mocked(api).mockRejectedValueOnce(new TypeError('Connection lost'));
    expect(await editReel(input)).toEqual({
      ok: false,
      error: 'reels.editUnconfirmed',
      unconfirmed: true,
    });
    expect(api).toHaveBeenCalledTimes(5);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
  it('keeps a successful alt-only clear exact on existing endpoint without changing caption', async () => {
    preflight();
    vi.mocked(api).mockResolvedValueOnce({ id: mediaId, kind: 'VIDEO' });
    expect(
      await editReel({ ...scope, baseCaption: 'Before', baseAltText: 'Before alt', altText: '' }),
    ).toEqual({ ok: true, altTextSaved: '' });
    expect(api).toHaveBeenNthCalledWith(5, altPath, {
      method: 'PATCH',
      body: { altText: '' },
      ...readOptions,
      noRetry: true,
    });
    expect(api).toHaveBeenCalledTimes(5);
    expect(revalidatePath).toHaveBeenCalledTimes(2);
  });
  it('exact combined caption and alt receipts both returned', async () => {
    preflight();
    vi.mocked(api)
      .mockResolvedValueOnce(edited)
      .mockResolvedValueOnce({ ...asset, altText: 'Alt draft' });
    expect(await editReel(input)).toEqual({
      ok: true,
      captionSaved: 'Edited caption',
      altTextSaved: 'Alt draft',
    });
    expect(api).toHaveBeenCalledTimes(6);
  });
  it('retired owner and independently owned but mismatched reel/companion/asset reject before writes', async () => {
    vi.mocked(api).mockResolvedValueOnce({ userId: another });
    expect(await editReel(input)).toMatchObject({ ok: false, unconfirmed: true });
    expect(api).toHaveBeenCalledTimes(1);
    for (const bad of [
      { ...reel, postId: another },
      { ...reel, authorId: another },
      { ...reel, media: { ...asset, id: another } },
      { ...reel, caption: 'Newer caption' },
    ]) {
      vi.resetAllMocks();
      vi.mocked(api).mockResolvedValueOnce({ userId: expectedViewerId }).mockResolvedValueOnce(bad);
      expect(await editReel(input)).toMatchObject({ ok: false, unconfirmed: true });
      expect(api).toHaveBeenCalledTimes(2);
    }
    vi.resetAllMocks();
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: expectedViewerId })
      .mockResolvedValueOnce(reel)
      .mockResolvedValueOnce({ ...post, media: [] });
    expect(await editReel(input)).toMatchObject({ ok: false, unconfirmed: true });
    expect(api).toHaveBeenCalledTimes(3);
  });
  it('delete is exact owner reel 204 with no retries; current identity or loss is review-only', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: expectedViewerId })
      .mockResolvedValueOnce(reel)
      .mockResolvedValueOnce(undefined);
    expect(await deleteReel(scope)).toEqual({ ok: true });
    expect(api).toHaveBeenNthCalledWith(3, reelPath, {
      method: 'DELETE',
      expectedStatus: 204,
      rejectRedirect: true,
      noRetry: true,
    });
    vi.resetAllMocks();
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: expectedViewerId })
      .mockResolvedValueOnce(reel)
      .mockRejectedValueOnce(new TypeError('lost'));
    expect(await deleteReel(scope)).toMatchObject({ ok: false, unconfirmed: true });
    expect(api).toHaveBeenCalledTimes(3);
    vi.resetAllMocks();
    vi.mocked(api).mockResolvedValueOnce({ userId: another });
    expect(await deleteReel(scope)).toMatchObject({ ok: false, unconfirmed: true });
    expect(api).toHaveBeenCalledTimes(1);
  });
});
