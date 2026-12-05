import { beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { observePostFanout } from '@/lib/post-fanout';
import { createPost } from './actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('@/lib/post-fanout', () => ({ observePostFanout: vi.fn() }));

const asset = '11111111-1111-4111-8111-111111111111';
const authorSelected = '22222222-2222-4222-8222-222222222222';
const actionState = { ok: true };
const committed = { id: 'fixture-id', state: 'PUBLISHED' };

function photos() {
  const data = new FormData();
  data.set('audience', 'CUSTOM');
  data.append('customAudienceUserIds', authorSelected);
  data.append('mediaAssetIds', asset);
  return data;
}

beforeEach(() => vi.resetAllMocks());

it('returns a committed immediate photo-only receipt without tying it to Flight revalidation', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(committed)
    .mockResolvedValueOnce({ items: [committed] });
  vi.mocked(observePostFanout).mockImplementationOnce(async (read) => {
    const observed = await read(new AbortController().signal);
    expect(observed).toBe(true);
    return observed;
  });
  expect(await createPost(actionState, photos())).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/posts', {
    method: 'POST',
    body: {
      audience: 'CUSTOM',
      customAudienceUserIds: [authorSelected],
      mediaAssetIds: [asset],
    },
  });
  expect(api).toHaveBeenNthCalledWith(
    2,
    '/api/v1/feed?limit=5',
    expect.objectContaining({ noRetry: true }),
  );
  expect(api).toHaveBeenCalledTimes(2);
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('offers only the confirmed post when the timeline observation expires without seeing it', async () => {
  const id = '33333333-3333-4333-8333-333333333333';
  vi.mocked(api).mockResolvedValueOnce({ id, state: 'PUBLISHED' });
  vi.mocked(observePostFanout).mockResolvedValueOnce(false);

  expect(await createPost(actionState, photos())).toEqual({
    ok: true,
    publishedPostId: id,
    publishedFeedPending: true,
  });
  expect(api).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('returns the exact confirmed poll link even when the backend already sees it in the feed', async () => {
  const id = '33333333-3333-4333-8333-333333333333';
  vi.mocked(api).mockResolvedValueOnce({ id, state: 'PUBLISHED' });
  vi.mocked(observePostFanout).mockResolvedValueOnce(true);
  const data = new FormData();
  data.set('pollEnabled', 'on');
  data.set('pollQuestion', 'Fixture question');
  data.set('pollDuration', '86400');
  data.append('pollOption', 'First');
  data.append('pollOption', 'Second');

  expect(await createPost(actionState, data)).toEqual({ ok: true, publishedPostId: id });
  expect(api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/posts',
    expect.objectContaining({ method: 'POST' }),
  );
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('does not offer a published-post link for a post still pending approval', async () => {
  const id = '33333333-3333-4333-8333-333333333333';
  vi.mocked(api).mockResolvedValueOnce({ id, state: 'PENDING_APPROVAL' });
  vi.mocked(observePostFanout).mockResolvedValueOnce(false);

  expect(await createPost(actionState, photos())).toEqual({ ok: true });
  expect(api).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('keeps scheduled publishing separate and retains its existing invalidation', async () => {
  vi.mocked(api).mockResolvedValueOnce({ id: 'fixture-id', state: 'SCHEDULED' });
  const data = photos();
  data.set('scheduledFor', '2050-06-12T10:00:00.000Z');
  expect(await createPost(actionState, data)).toEqual({ ok: true, code: 'SCHEDULED' });
  expect(revalidatePath).toHaveBeenCalledExactlyOnceWith('/scheduled');
  expect(observePostFanout).not.toHaveBeenCalled();
  expect(api).toHaveBeenCalledOnce();
});

it('preserves a committed alt-text warning and never replays the post', async () => {
  vi.mocked(api)
    .mockRejectedValueOnce(new Error('fixture alt refusal'))
    .mockResolvedValueOnce(committed);
  const data = photos();
  data.set(`alt:${asset}`, 'Fixture description');
  expect(await createPost(actionState, data)).toEqual({
    ok: true,
    code: 'ALT_TEXT_NOT_SAVED',
    error: 'Posted, but a photo description could not be saved.',
  });
  expect(api).toHaveBeenCalledTimes(2);
  expect(observePostFanout).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('keeps validation and backend refusal authoritative without refreshing or observing a failed write', async () => {
  expect(await createPost(actionState, new FormData())).toEqual({
    ok: false,
    error: 'Write something or add a photo first.',
  });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(
      403,
      {
        error: { code: 'FORBIDDEN', message: 'Fixture audience refused.' },
      },
      '',
    ),
  );
  expect(await createPost(actionState, photos())).toEqual({
    ok: false,
    code: 'FORBIDDEN',
    error: 'Fixture audience refused.',
  });
  expect(api).toHaveBeenCalledOnce();
  expect(observePostFanout).not.toHaveBeenCalled();
  expect(revalidatePath).not.toHaveBeenCalled();
});
