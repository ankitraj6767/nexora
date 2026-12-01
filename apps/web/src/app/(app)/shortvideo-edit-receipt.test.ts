import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '@/lib/api';
import { revalidatePath } from 'next/cache';
import { editReel } from './shortvideo-actions';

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
vi.mock('@/i18n/server', () => ({
  getT: () => Promise.resolve((key: string) => key),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const itemId = '00000000-0000-0000-0000-000000000010';
const postId = '00000000-0000-0000-0000-000000000020';
const mediaId = '00000000-0000-0000-0000-000000000030';
const input = { itemId, postId, caption: ' Edited caption ', mediaId, altText: ' Alt draft ' };
const postPath = `/api/v1/posts/${postId}`;
const altPath = `/api/v1/media/${mediaId}/alt-text`;

beforeEach(() => vi.resetAllMocks());

describe('reel edit receipts use only acknowledged writes', () => {
  it('returns and refreshes an acknowledged caption even when the alt text is rejected', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce({ body: 'Canonical edited caption' })
      .mockRejectedValueOnce(new ApiError(422, undefined, 'Invalid alt text'));

    expect(await editReel(input)).toEqual({
      ok: false,
      error: 'Alt text exceeds its limit.',
      captionSaved: 'Canonical edited caption',
    });
    expect(api).toHaveBeenNthCalledWith(1, postPath, {
      method: 'PATCH',
      body: { body: 'Edited caption' },
    });
    expect(api).toHaveBeenNthCalledWith(2, altPath, {
      method: 'PATCH',
      body: { altText: 'Alt draft' },
    });
    expect(api).toHaveBeenCalledTimes(2);
    expect(vi.mocked(revalidatePath).mock.calls).toEqual([['/reels'], [`/p/${postId}`]]);
  });

  it('does not call a lost response an alt-text refusal or retry it', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce({ body: 'Edited caption' })
      .mockRejectedValueOnce(new TypeError('Connection lost'));

    expect(await editReel(input)).toEqual({
      ok: false,
      error: 'reels.altTextUnconfirmed',
      captionSaved: 'Edited caption',
    });
    expect(api).toHaveBeenCalledTimes(2);
    expect(revalidatePath).toHaveBeenCalledTimes(2);
  });

  it('does not acknowledge or attempt a second edit if the caption response was lost', async () => {
    vi.mocked(api).mockRejectedValueOnce(new TypeError('Connection lost'));

    expect(await editReel(input)).toEqual({ ok: false, error: 'reels.editUnconfirmed' });
    expect(api).toHaveBeenCalledTimes(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('keeps a successful alt-only update on the existing endpoint', async () => {
    vi.mocked(api).mockResolvedValueOnce({});
    expect(await editReel({ itemId, postId, mediaId, altText: '' })).toEqual({ ok: true });
    expect(api).toHaveBeenCalledExactlyOnceWith(altPath, {
      method: 'PATCH',
      body: { altText: '' },
    });
    expect(revalidatePath).toHaveBeenCalledTimes(2);
  });
});
