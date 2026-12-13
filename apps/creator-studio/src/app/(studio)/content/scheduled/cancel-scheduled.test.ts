import { beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { deleteScheduled } from './actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const id = '11111111-1111-4111-8111-111111111111';
const path = `/api/v1/posts/${id}/schedule`;

beforeEach(() => vi.resetAllMocks());

it('cancels only through the dedicated scheduled endpoint', async () => {
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect((await deleteScheduled(id)).success).toBeDefined();
  expect(api).toHaveBeenCalledExactlyOnceWith(path, { method: 'DELETE', expectedStatus: 204 });
  expect(revalidatePath).toHaveBeenCalledWith('/content/scheduled');
});

it.each([200, 404, 405, 503])('never uses ordinary deletion after a %i', async (status) => {
  vi.mocked(api).mockRejectedValueOnce(new ApiError(status, undefined, 'Inert error'));
  const result = await deleteScheduled(id);
  expect(result.success).toBeUndefined();
  if (status === 404)
    expect(result.error).toBe('This post is no longer available as a scheduled post.');
  expect(result.checkStatus).toBe(status === 405 ? undefined : true);
  expect(api).toHaveBeenCalledExactlyOnceWith(path, { method: 'DELETE', expectedStatus: 204 });
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('offers a read-only check without retry after a network rejection', async () => {
  vi.mocked(api).mockRejectedValueOnce(new TypeError('Network error'));
  expect(await deleteScheduled(id)).toEqual({
    error: 'We could not confirm that the scheduled post was cancelled.',
    checkStatus: true,
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(path, { method: 'DELETE', expectedStatus: 204 });
  expect(revalidatePath).not.toHaveBeenCalled();
});
