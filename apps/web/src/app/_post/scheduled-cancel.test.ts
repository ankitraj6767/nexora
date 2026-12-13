import { beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { deleteScheduledPost } from './post-actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('@/lib/people', () => ({ hydratePeople: vi.fn(), personName: vi.fn() }));
vi.mock('@/lib/conversations', () => ({ conversationTitle: vi.fn(), isIncomingRequest: vi.fn() }));
vi.mock('@/lib/seo', () => ({ absoluteUrl: vi.fn() }));
vi.mock('../(app)/messages/messaging-actions', () => ({ sendMessage: vi.fn() }));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));

const id = '11111111-1111-4111-8111-111111111111';
const schedule = `/api/v1/posts/${id}/schedule`;

beforeEach(() => vi.resetAllMocks());

it('cancels only through the dedicated scheduled endpoint on a true 204', async () => {
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await deleteScheduledPost(id)).toEqual({ ok: true });
  expect(api).toHaveBeenCalledExactlyOnceWith(schedule, {
    method: 'DELETE',
    expectedStatus: 204,
    rejectRedirect: true,
  });
  expect(revalidatePath).toHaveBeenCalledExactlyOnceWith('/scheduled');
});

it.each([200, 404, 405, 503])(
  'never falls back to ordinary deletion after a %i',
  async (status) => {
    vi.mocked(api).mockRejectedValueOnce(new ApiError(status, undefined, 'Inert error'));
    const result = await deleteScheduledPost(id);
    expect(result.ok).toBe(false);
    if (status === 404) expect(result.error).toBe('scheduled.noLongerScheduled');
    expect(result.checkStatus).toBe(status === 405 ? undefined : true);
    expect(api).toHaveBeenCalledExactlyOnceWith(schedule, {
      method: 'DELETE',
      expectedStatus: 204,
      rejectRedirect: true,
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);

it('offers a separate read without repeating an ambiguous cancellation transport failure', async () => {
  vi.mocked(api).mockRejectedValueOnce(new TypeError('Synthetic transport failure'));
  expect(await deleteScheduledPost(id)).toEqual({
    ok: false,
    error: 'scheduled.cancelUnconfirmed',
    checkStatus: true,
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(schedule, {
    method: 'DELETE',
    expectedStatus: 204,
    rejectRedirect: true,
  });
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('does not offer status recovery for a confirmed permission refusal', async () => {
  vi.mocked(api).mockRejectedValueOnce(new ApiError(403, undefined, 'Synthetic refusal'));
  expect((await deleteScheduledPost(id)).checkStatus).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(1);
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('does not send a request with an invalid scheduled post identity', async () => {
  expect((await deleteScheduledPost('invalid-id')).ok).toBe(false);
  expect(api).not.toHaveBeenCalled();
});
