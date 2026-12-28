import { beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { deleteScheduled } from './actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const owner = '22222222-2222-4222-8222-222222222222';
const profile = { userId: owner, isSelf: true };
const read = { method: 'GET', expectedStatus: 200, cache: 'no-store' };
const id = '11111111-1111-4111-8111-111111111111';
const path = `/api/v1/posts/${id}/schedule`;

beforeEach(() => vi.resetAllMocks());

it('cancels only through the dedicated scheduled endpoint', async () => {
  vi.mocked(api).mockResolvedValueOnce(profile).mockResolvedValueOnce(undefined);
  expect((await deleteScheduled(owner, id)).success).toBeDefined();
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, path, { method: 'DELETE', expectedStatus: 204 });
  expect(revalidatePath).toHaveBeenCalledWith('/content/scheduled');
});

it.each([200, 404, 405, 503])('never uses ordinary deletion after a %i', async (status) => {
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockRejectedValueOnce(new ApiError(status, undefined, 'Inert error'));
  const result = await deleteScheduled(owner, id);
  expect(result.success).toBeUndefined();
  if (status === 404)
    expect(result.error).toBe('This post is no longer available as a scheduled post.');
  expect(result.checkStatus).toBe(status === 405 ? undefined : true);
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, path, { method: 'DELETE', expectedStatus: 204 });
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('offers a read-only check without retry after a network rejection', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockRejectedValueOnce(new TypeError('Network error'));
  expect(await deleteScheduled(owner, id)).toEqual({
    error: 'We could not confirm that the scheduled post was cancelled.',
    checkStatus: true,
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, path, { method: 'DELETE', expectedStatus: 204 });
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('refuses a stale or unconfirmed originating account before cancellation', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: id, isSelf: true })
    .mockResolvedValueOnce({ userId: owner, isSelf: false });
  expect((await deleteScheduled(owner, id)).error).toContain('No change was attempted');
  expect((await deleteScheduled(owner, id)).error).toContain('No change was attempted');
  expect((await deleteScheduled('invalid', id)).error).toContain('No change was attempted');
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', read],
    ['/api/v1/users/me', read],
  ]);
  expect(revalidatePath).not.toHaveBeenCalled();
});
