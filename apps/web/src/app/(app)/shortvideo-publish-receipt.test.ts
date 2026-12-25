import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { publishReel } from './shortvideo-actions';

vi.mock('@/lib/api', () => ({
  api: vi.fn(),
  ApiError: class extends Error {
    constructor(
      readonly status: number,
      _body: unknown,
      message: string,
    ) {
      super(message);
    }
    fieldMessage() {
      return undefined;
    }
  },
}));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));

const viewer = '00000000-0000-0000-0000-000000000001';
const mediaId = '00000000-0000-0000-0000-000000000002';
const id = '00000000-0000-0000-0000-000000000003';
const postId = '00000000-0000-0000-0000-000000000004';
const another = '00000000-0000-0000-0000-000000000005';
const input = {
  expectedViewerId: viewer,
  mediaAssetId: mediaId,
  caption: ' Caption\n\n\n here ',
  audience: 'FRIENDS',
  durationMs: 3000,
  altText: ' Description ',
};
const own = { userId: viewer };
const media = { id: mediaId, kind: 'VIDEO', altText: 'Description', status: 'PROCESSING' };
const receipt = {
  id,
  postId,
  authorId: viewer,
  media,
  caption: 'Caption\n\n here',
  durationMs: 3100,
  audience: 'FRIENDS',
};
const publishOptions = {
  method: 'POST',
  body: {
    mediaAssetId: mediaId,
    durationMs: 3000,
    caption: 'Caption\n\n\n here',
    audience: 'FRIENDS',
  },
  expectedStatus: 201,
  rejectRedirect: true,
  noRetry: true,
};
const unknown = { ok: false, error: 'reels.publishUnconfirmed', unconfirmed: true };
beforeEach(() => vi.resetAllMocks());

describe('reel publish receipts', () => {
  it('requires own account and exact description then accepts confirmed processing receipt, not ready', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce(own)
      .mockResolvedValueOnce(media)
      .mockResolvedValueOnce(receipt);
    expect(await publishReel(input)).toEqual({ ok: true, id, postId });
    expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', {
      expectedStatus: 200,
      rejectRedirect: true,
    });
    expect(api).toHaveBeenNthCalledWith(2, `/api/v1/media/${mediaId}/alt-text`, {
      method: 'PATCH',
      body: { altText: 'Description' },
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
    });
    expect(api).toHaveBeenNthCalledWith(3, '/api/v1/shortvideos', publishOptions);
    expect(api).toHaveBeenCalledTimes(3);
  });
  it('denies stale owner before either mutation', async () => {
    vi.mocked(api).mockResolvedValueOnce({ userId: another });
    expect(await publishReel(input)).toEqual({ ok: false, error: 'reels.publishError' });
    expect(api).toHaveBeenCalledTimes(1);
  });
  it('does not publish after lost or mismatched alt text receipt', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce(own)
      .mockResolvedValueOnce({ ...media, id: another });
    expect(await publishReel(input)).toEqual({ ok: false, error: 'reels.altTextUnconfirmed' });
    expect(api).toHaveBeenCalledTimes(2);
  });
  it.each([
    null,
    {},
    { ...receipt, postId: 'not-id' },
    { ...receipt, authorId: another },
    { ...receipt, media: { ...media, id: another } },
    { ...receipt, audience: 'PUBLIC' },
    { ...receipt, caption: 'Something else' },
    { ...receipt, durationMs: 999999 },
  ])('treats malformed/mismatched publish receipt as unconfirmed: %j', async (bad) => {
    vi.mocked(api)
      .mockResolvedValueOnce(own)
      .mockResolvedValueOnce(media)
      .mockResolvedValueOnce(bad);
    expect(await publishReel(input)).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(3);
  });
  it('treats transport loss and conflict as unconfirmed without replay', async () => {
    for (const error of [new Error('lost response'), new ApiError(409, undefined, 'Conflict')]) {
      vi.resetAllMocks();
      vi.mocked(api)
        .mockResolvedValueOnce(own)
        .mockResolvedValueOnce(media)
        .mockRejectedValueOnce(error);
      expect(await publishReel(input)).toEqual(unknown);
      expect(api).toHaveBeenCalledTimes(3);
    }
  });
  it('preserves definite validation denial', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce(own)
      .mockRejectedValueOnce(new ApiError(422, undefined, 'Too long'));
    expect(await publishReel({ ...input, altText: '' })).toEqual({ ok: false, error: 'Too long' });
    expect(api).toHaveBeenCalledTimes(2);
  });
  it('does not send invalid duration or audience', async () => {
    expect(await publishReel({ ...input, durationMs: 180001 })).toEqual({
      ok: false,
      error: 'reels.publishError',
    });
    expect(await publishReel({ ...input, audience: 'CUSTOM' })).toEqual({
      ok: false,
      error: 'reels.publishError',
    });
    expect(api).not.toHaveBeenCalled();
  });
});
