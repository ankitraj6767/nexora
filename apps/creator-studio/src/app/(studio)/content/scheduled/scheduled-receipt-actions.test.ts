import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { publishNow, reschedulePost } from './actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const id = '11111111-1111-4111-8111-111111111111';
const authorId = '22222222-2222-4222-8222-222222222222';
const other = '33333333-3333-4333-8333-333333333333';
const profile = { userId: authorId, isSelf: true };
const before = '2040-12-13T10:00:00.000Z';
const after = '2040-12-13T12:00:00.000Z';
const postPath = `/api/v1/posts/${id}`;
const read = { method: 'GET', expectedStatus: 200, cache: 'no-store' };
const current = {
  id,
  authorId,
  isOwn: true,
  state: 'SCHEDULED',
  audience: 'PRIVATE',
  pendingApproval: false,
  scheduledFor: before,
};

beforeEach(() => vi.resetAllMocks());
function prepare() {
  vi.mocked(api).mockResolvedValueOnce(profile).mockResolvedValueOnce(current);
}

describe('scheduled owner receipt', () => {
  it.each(['', '2040-12-13T10:00', '2040-02-31T10:00:00Z', '2040-12-13T10:00:00.000001Z'])(
    'does not write an invalid, non-absolute or silently rounded schedule (%s)',
    async (when) => {
      expect((await reschedulePost(authorId, id, when)).error).toBeTruthy();
      expect(api).not.toHaveBeenCalled();
    },
  );

  it('does not write an invalid post reference or unverified account', async () => {
    expect((await publishNow(authorId, 'invalid')).error).toBeTruthy();
    expect(api).not.toHaveBeenCalled();
    vi.mocked(api).mockResolvedValueOnce({ ...profile, isSelf: false });
    expect((await publishNow(authorId, id)).error).toContain('No change was attempted');
    expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me', read);
  });

  it.each([
    null,
    { ...current, id: other },
    { ...current, authorId: other },
    { ...current, isOwn: false },
    { ...current, state: 'PUBLISHED', scheduledFor: null },
    { ...current, pendingApproval: true },
    { ...current, archivedAt: before },
    { ...current, authorPage: { pageId: other } },
  ])(
    'does not attempt a mutation unless the current post is an exact owned schedule (%s)',
    async (response) => {
      vi.mocked(api).mockResolvedValueOnce(profile).mockResolvedValueOnce(response);
      const result = await publishNow(authorId, id);
      expect(result.success).toBeUndefined();
      expect(result.checkStatus).toBe(true);
      expect(result.error).toContain('No change was attempted');
      expect(api).toHaveBeenCalledTimes(2);
      expect(revalidatePath).not.toHaveBeenCalled();
    },
  );

  it('accepts exactly the requested new instant and does not change the private audience', async () => {
    prepare();
    vi.mocked(api).mockResolvedValueOnce({ ...current, scheduledFor: '2040-12-13T12:00:00Z' });
    expect(await reschedulePost(authorId, id, after)).toEqual({
      success: 'Moved.',
      receipt: { postId: id, state: 'SCHEDULED', audience: 'PRIVATE', scheduledFor: after },
    });
    expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
    expect(api).toHaveBeenNthCalledWith(2, postPath, read);
    expect(api).toHaveBeenNthCalledWith(3, `${postPath}/schedule`, {
      method: 'PATCH',
      body: { scheduledFor: after },
      expectedStatus: 200,
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('confirms immediate publication only for the exact private post with no remaining schedule', async () => {
    prepare();
    vi.mocked(api).mockResolvedValueOnce({ ...current, state: 'PUBLISHED', scheduledFor: null });
    expect(await publishNow(authorId, id)).toEqual({
      success: 'Published to the selected audience.',
      receipt: { postId: id, state: 'PUBLISHED', audience: 'PRIVATE' },
    });
    expect(api).toHaveBeenNthCalledWith(3, `${postPath}/publish-now`, {
      method: 'POST',
      expectedStatus: 200,
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe('uncertain scheduled writes', () => {
  it.each([
    null,
    { ...current, id: other, scheduledFor: after },
    { ...current, authorId: other, scheduledFor: after },
    { ...current, isOwn: false, scheduledFor: after },
    { ...current, audience: 'PUBLIC', scheduledFor: after },
    { ...current, state: 'PUBLISHED', scheduledFor: null },
    { ...current, scheduledFor: before },
    { ...current, scheduledFor: '2040-12-13T12:00:00.000001Z' },
  ])(
    'requires status readback instead of claiming a move on a mismatched response (%s)',
    async (response) => {
      prepare();
      vi.mocked(api).mockResolvedValueOnce(response);
      const result = await reschedulePost(authorId, id, after);
      expect(result).toMatchObject({
        checkStatus: true,
        recoveryKind: 'move',
        requestedFor: after,
      });
      expect(result.success).toBeUndefined();
      expect(api).toHaveBeenCalledTimes(3);
      expect(revalidatePath).not.toHaveBeenCalled();
    },
  );

  it.each([
    current,
    { ...current, state: 'PUBLISHED' },
    { ...current, state: 'PUBLISHED', scheduledFor: null, audience: 'PUBLIC' },
    { ...current, state: 'PUBLISHED', scheduledFor: null, authorId: other },
    { ...current, state: 'PENDING_APPROVAL', scheduledFor: null },
  ])('does not claim an invalid publication receipt (%s)', async (response) => {
    prepare();
    vi.mocked(api).mockResolvedValueOnce(response);
    const result = await publishNow(authorId, id);
    expect(result).toMatchObject({ checkStatus: true, recoveryKind: 'publish' });
    expect(result.success).toBeUndefined();
    expect(api).toHaveBeenCalledTimes(3);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    new TypeError('Network lost'),
    new ApiError(408, undefined, 'Timeout'),
    new ApiError(503, undefined, 'Unavailable'),
    new ApiError(201, undefined, 'Unexpected status'),
    new ApiError(404, undefined, 'No longer scheduled'),
    new ApiError(409, undefined, 'State changed'),
  ])('does not replay publish or claim a success after an ambiguous write (%s)', async (error) => {
    prepare();
    vi.mocked(api).mockRejectedValueOnce(error);
    const result = await publishNow(authorId, id);
    expect(result.checkStatus).toBe(true);
    expect(result.success).toBeUndefined();
    expect(api).toHaveBeenCalledTimes(3);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('leaves valid permission refusals and cancellation separate', async () => {
    prepare();
    vi.mocked(api).mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
    );
    const result = await publishNow(authorId, id);
    expect(result.error).toContain('can still delete scheduled posts');
    expect(result.checkStatus).toBeUndefined();
    expect(api).toHaveBeenCalledTimes(3);
  });
});

it('originating queue account must match current exact self before any move or publish post read', async () => {
  vi.mocked(api).mockResolvedValue({ userId: other, isSelf: true });
  expect((await publishNow(authorId, id)).error).toContain('No change was attempted');
  expect((await reschedulePost(authorId, id, after)).error).toContain('No change was attempted');
  expect((await publishNow('invalid', id)).error).toContain('No change was attempted');
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', read],
    ['/api/v1/users/me', read],
  ]);
});
