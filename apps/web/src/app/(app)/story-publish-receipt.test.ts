import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { createMediaStory, createTextStory } from './stories-actions';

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
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const id = '00000000-0000-0000-0000-000000000001';
const owner = '00000000-0000-0000-0000-000000000002';
const mediaId = '00000000-0000-0000-0000-000000000003';
const stickerId = '00000000-0000-0000-0000-000000000004';
const mentionId = '00000000-0000-0000-0000-000000000005';
const pollId = '00000000-0000-0000-0000-000000000006';
const own = { userId: owner };
const sticker = { kind: 'MENTION', payload: { userId: mentionId }, positionX: 0.3, positionY: 0.7 };
const poll = {
  kind: 'POLL',
  payload: { question: 'Which?', options: ['Yes', 'No'] },
  positionX: 0.5,
  positionY: 0.5,
};
const input = {
  kind: 'TEXT',
  textBody: 'Story',
  audience: 'FRIENDS',
  background: '#6360E8',
  stickers: [sticker, poll],
};
const receipt = {
  ...input,
  id,
  authorId: owner,
  createdAt: '2026-01-01T00:00:00Z',
  expiresAt: '2026-01-02T00:00:00Z',
  stickers: [
    { ...poll, id: pollId },
    {
      ...sticker,
      id: stickerId,
      positionX: 0.3000000119,
      payload: { ...sticker.payload, handle: 'resolved' },
    },
  ],
};
const media = { id: mediaId, kind: 'IMAGE', altText: 'Description', status: 'PROCESSING' };
const photoInput = {
  expectedViewerId: owner,
  mediaAssetId: mediaId,
  video: false,
  caption: 'Picture',
  audience: 'FRIENDS',
  altText: 'Description',
};
const unknown = { ok: false, error: 'stories.shareUnconfirmed', unconfirmed: true };
function textForm() {
  const form = new FormData();
  form.set('textBody', ' Story ');
  form.set('audience', 'FRIENDS');
  form.set('background', '#6360E8');
  form.set('stickers', JSON.stringify([sticker, poll]));
  return form;
}
beforeEach(() => vi.resetAllMocks());

describe('story publication', () => {
  it('uses exact own text, audience, sticker payload and persisted identity regardless of row order', async () => {
    vi.mocked(api).mockResolvedValueOnce(own).mockResolvedValueOnce(receipt);
    expect(await createTextStory(owner, textForm())).toEqual({ ok: true, id });
    expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', {
      expectedStatus: 200,
      rejectRedirect: true,
    });
    expect(api).toHaveBeenNthCalledWith(2, '/api/v1/stories', {
      method: 'POST',
      body: input,
      expectedStatus: 201,
      noRetry: true,
      rejectRedirect: true,
    });
    expect(api).toHaveBeenCalledTimes(2);
  });
  it.each([
    null,
    {},
    { ...receipt, authorId: mentionId },
    { ...receipt, audience: 'PUBLIC' },
    { ...receipt, stickers: [] },
    {
      ...receipt,
      stickers: [
        { ...poll, id: pollId },
        { ...sticker, id: stickerId, payload: { userId: pollId } },
      ],
    },
    { ...receipt, expiresAt: receipt.createdAt },
    { ...receipt, textBody: 'Different' },
  ])('does not acknowledge malformed/mismatched story: %j', async (bad) => {
    vi.mocked(api).mockResolvedValueOnce(own).mockResolvedValueOnce(bad);
    expect(await createTextStory(owner, textForm())).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(2);
  });
  it('denies stale owner before a story or description write', async () => {
    vi.mocked(api).mockResolvedValueOnce({ userId: mentionId });
    expect(await createMediaStory(photoInput)).toEqual({
      ok: false,
      error: 'composer.publishFailed',
    });
    expect(api).toHaveBeenCalledTimes(1);
  });
  it('validates exact description and processing media receipt without claiming readiness', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce(own)
      .mockResolvedValueOnce(media)
      .mockResolvedValueOnce({
        ...receipt,
        kind: 'PHOTO',
        textBody: 'Picture',
        background: null,
        media,
        stickers: [],
      });
    expect(await createMediaStory(photoInput)).toEqual({ ok: true, id });
    expect(api).toHaveBeenNthCalledWith(2, `/api/v1/media/${mediaId}/alt-text`, {
      method: 'PATCH',
      body: { altText: 'Description' },
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
    });
    expect(api).toHaveBeenNthCalledWith(3, '/api/v1/stories', {
      method: 'POST',
      body: { kind: 'PHOTO', mediaAssetId: mediaId, textBody: 'Picture', audience: 'FRIENDS' },
      expectedStatus: 201,
      noRetry: true,
      rejectRedirect: true,
    });
  });
  it('does not publish after mismatched description response', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce(own)
      .mockResolvedValueOnce({ ...media, id: mentionId });
    expect(await createMediaStory(photoInput)).toEqual({
      ok: false,
      error: 'reels.altTextUnconfirmed',
    });
    expect(api).toHaveBeenCalledTimes(2);
  });
  it('does not automatically replay an ambiguous story write', async () => {
    for (const error of [new Error('lost'), new ApiError(409, undefined, 'Conflict')]) {
      vi.resetAllMocks();
      vi.mocked(api).mockResolvedValueOnce(own).mockRejectedValueOnce(error);
      expect(await createTextStory(owner, textForm())).toEqual(unknown);
      expect(api).toHaveBeenCalledTimes(2);
    }
  });
  it('preserves explicit validation denial', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce(own)
      .mockRejectedValueOnce(new ApiError(422, undefined, 'Invalid story'));
    expect(await createTextStory(owner, textForm())).toEqual({ ok: false, error: 'Invalid story' });
    expect(api).toHaveBeenCalledTimes(2);
  });
});
