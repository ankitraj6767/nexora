import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { voteStoryPoll } from './stories-actions';

vi.mock('@/lib/api', () => ({
  api: vi.fn(),
  ApiError: class extends Error {
    readonly code: string;
    constructor(
      readonly status: number,
      body: { error?: { code?: string; message?: string } } | undefined,
      message: string,
    ) {
      super(body?.error?.message ?? message);
      this.code = body?.error?.code ?? 'UNKNOWN';
    }
  },
}));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const viewer = '00000000-0000-0000-0000-000000000001';
const story = '00000000-0000-0000-0000-000000000002';
const sticker = '00000000-0000-0000-0000-000000000003';
const another = '00000000-0000-0000-0000-000000000004';
const options = ['First', 'Second'];
const poll = { options, canVote: false, viewerVote: 1, counts: [0, 1], totalVotes: 1 };
const unknown = {
  ok: false,
  code: 'STORY_POLL_UNCONFIRMED',
  error: 'stories.poll.voteUnconfirmed',
};
beforeEach(() => vi.resetAllMocks());
describe('exact one-time story poll vote', () => {
  it('checks the viewer then exact API receipt, no retry', async () => {
    vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockResolvedValueOnce(poll);
    expect(await voteStoryPoll(story, sticker, 1, viewer, options)).toEqual({ ok: true, poll });
    expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', {
      expectedStatus: 200,
      rejectRedirect: true,
    });
    expect(api).toHaveBeenNthCalledWith(2, `/api/v1/stories/${story}/polls/${sticker}/vote`, {
      method: 'PUT',
      body: { optionIndex: 1 },
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
    });
  });
  it('denies a stale viewer before vote', async () => {
    vi.mocked(api).mockResolvedValueOnce({ userId: another });
    expect(await voteStoryPoll(story, sticker, 1, viewer, options)).toEqual({
      ok: false,
      error: 'stories.poll.voteFailed',
    });
    expect(api).toHaveBeenCalledTimes(1);
  });
  it.each([
    null,
    {},
    { ...poll, viewerVote: 0 },
    { ...poll, options: ['Other', 'Second'] },
    { ...poll, totalVotes: 2 },
  ])('treats malformed vote receipt as unknown %j', async (bad) => {
    vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockResolvedValueOnce(bad);
    expect(await voteStoryPoll(story, sticker, 1, viewer, options)).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(2);
  });
  it('does not replay ambiguous transport loss', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: viewer })
      .mockRejectedValueOnce(new Error('lost'));
    expect(await voteStoryPoll(story, sticker, 1, viewer, options)).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(2);
  });
  it('preserves already voted and expiry without claiming our requested answer', async () => {
    // Real ApiError carries the server envelope code.
    for (const code of ['POLL_ALREADY_VOTED', 'STORY_EXPIRED']) {
      vi.resetAllMocks();
      const error = new ApiError(409, { error: { code, message: 'Refused' } }, 'Refused');
      vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockRejectedValueOnce(error);
      expect(await voteStoryPoll(story, sticker, 1, viewer, options)).toEqual({
        ok: false,
        code,
        error: 'Refused',
      });
      expect(api).toHaveBeenCalledTimes(2);
    }
  });
});
