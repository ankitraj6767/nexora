import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { replyToStory, setStoryReaction } from './stories-actions';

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

const owner = '00000000-0000-0000-0000-000000000001';
const story = '00000000-0000-0000-0000-000000000002';
const conversation = '00000000-0000-0000-0000-000000000003';
const client = '00000000-0000-0000-0000-000000000004';
const messageId = '00000000-0000-0000-0000-000000000005';
const another = '00000000-0000-0000-0000-000000000006';
const own = { userId: owner };
const message = {
  id: messageId,
  conversationId: conversation,
  senderId: owner,
  kind: 'STORY_REPLY',
  storyId: story,
  clientId: client,
  body: 'Hello',
  deletedForEveryone: false,
  pendingReview: false,
  editedFlag: false,
  media: [],
  sentAt: '2026-01-01T00:00:00Z',
};
const receipt = { conversationId: conversation, message };
const reactionUnknown = {
  ok: false,
  code: 'STORY_REACTION_UNCONFIRMED',
  error: 'stories.reactionUnconfirmed',
};
const replyUnknown = {
  ok: false,
  code: 'STORY_REPLY_UNCONFIRMED',
  error: 'stories.reply.unconfirmed',
};
beforeEach(() => vi.resetAllMocks());

describe('exact story reaction and reply', () => {
  it('uses exact owner and ownReaction receipt for switch and removal', async () => {
    const selected = { total: 2, breakdown: { LIKE: 2 }, ownReaction: 'LIKE' };
    vi.mocked(api).mockResolvedValueOnce(own).mockResolvedValueOnce(selected);
    expect(await setStoryReaction(story, 'LIKE', owner)).toEqual({ ok: true, state: selected });
    expect(api).toHaveBeenNthCalledWith(2, `/api/v1/reactions/STORY/${story}`, {
      method: 'PUT',
      body: { reactionType: 'LIKE' },
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
    });
    vi.resetAllMocks();
    const removed = { total: 1, breakdown: { LIKE: 1 } };
    vi.mocked(api).mockResolvedValueOnce(own).mockResolvedValueOnce(removed);
    expect(await setStoryReaction(story, null, owner)).toEqual({ ok: true, state: removed });
    expect(api).toHaveBeenNthCalledWith(2, `/api/v1/reactions/STORY/${story}`, {
      method: 'DELETE',
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
    });
  });
  it.each([
    null,
    {},
    { total: 1, breakdown: { LIKE: 1 }, viewerReaction: 'LIKE' },
    { total: 2, breakdown: { LIKE: 1 }, ownReaction: 'LIKE' },
    { total: 1, breakdown: { LIKE: 1 }, ownReaction: 'LOVE' },
  ])('rejects ambiguous reaction receipt %j', async (bad) => {
    vi.mocked(api).mockResolvedValueOnce(own).mockResolvedValueOnce(bad);
    expect(await setStoryReaction(story, 'LIKE', owner)).toEqual(reactionUnknown);
    expect(api).toHaveBeenCalledTimes(2);
  });
  it('requires matching current owner before either interaction', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: another })
      .mockResolvedValueOnce({ userId: another });
    expect(await setStoryReaction(story, 'LIKE', owner)).toEqual({
      ok: false,
      error: 'stories.reactFailed',
    });
    expect(await replyToStory(story, 'Hello', owner, client)).toEqual({
      ok: false,
      error: 'stories.reply.failed',
    });
    expect(api).toHaveBeenCalledTimes(2);
    expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', {
      expectedStatus: 200,
      rejectRedirect: true,
    });
    expect(api).toHaveBeenNthCalledWith(2, '/api/v1/users/me', {
      expectedStatus: 200,
      rejectRedirect: true,
    });
  });
  it('confirms exact story reply message id, conversation, body, owner and client id without exposing request/delivery', async () => {
    vi.mocked(api).mockResolvedValueOnce(own).mockResolvedValueOnce(receipt);
    expect(await replyToStory(story, ' Hello ', owner, client)).toEqual({
      ok: true,
      conversationId: conversation,
      messageId,
    });
    expect(api).toHaveBeenNthCalledWith(2, `/api/v1/stories/${story}/replies`, {
      method: 'POST',
      body: { body: 'Hello', clientId: client },
      expectedStatus: 201,
      rejectRedirect: true,
      noRetry: true,
    });
    expect(api).toHaveBeenCalledTimes(2);
  });
  it.each([
    null,
    {},
    { conversationId: conversation, message: { ...message, senderId: another } },
    { conversationId: another, message },
    { conversationId: conversation, message: { ...message, storyId: another } },
    { conversationId: conversation, message: { ...message, clientId: another } },
    { conversationId: conversation, message: { ...message, body: 'Wrong' } },
    { conversationId: conversation, message: { ...message, deletedForEveryone: true } },
  ])('rejects ambiguous reply receipt %j', async (bad) => {
    vi.mocked(api).mockResolvedValueOnce(own).mockResolvedValueOnce(bad);
    expect(await replyToStory(story, 'Hello', owner, client)).toEqual(replyUnknown);
    expect(api).toHaveBeenCalledTimes(2);
  });
  it('never automatically repeats a lost answer or reaction receipt', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce(own)
      .mockRejectedValueOnce(new Error('lost'))
      .mockResolvedValueOnce(own)
      .mockRejectedValueOnce(new ApiError(409, undefined, 'Conflict'));
    expect(await replyToStory(story, 'Hello', owner, client)).toEqual(replyUnknown);
    expect(await setStoryReaction(story, 'LIKE', owner)).toEqual(reactionUnknown);
    expect(api).toHaveBeenCalledTimes(4);
  });
  it('keeps definite 403 refusal distinct from unknown', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce(own)
      .mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'));
    expect(await replyToStory(story, 'Hello', owner, client)).toMatchObject({
      ok: false,
      error: 'Denied',
    });
    expect(api).toHaveBeenCalledTimes(2);
  });
});
