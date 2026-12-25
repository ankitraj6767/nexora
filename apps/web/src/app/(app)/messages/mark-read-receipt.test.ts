import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { revalidatePath } from 'next/cache';
import { markRead } from './messaging-actions';
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const uuid = (n: string) => '0191bedb-95c0-7000-8000-00000000000' + n;
const chat = uuid('1'),
  viewer = uuid('2'),
  message = uuid('3'),
  other = uuid('4');
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer });
});
it.each([0, 2])(
  'exact 200 acknowledgement (%i) does not refresh signed history link',
  async (receiptsWritten) => {
    vi.mocked(api).mockResolvedValueOnce({ receiptsWritten });
    expect(await markRead(chat, message, viewer)).toEqual({ ok: true });
    expect(api).toHaveBeenNthCalledWith(2, `/api/v1/conversations/${chat}/read`, {
      method: 'POST',
      body: { throughMessageId: message },
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
    });
    expect(api).toHaveBeenCalledTimes(2);
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);
it('changed current account cannot clear another viewer unread marker', async () => {
  vi.mocked(api).mockReset().mockResolvedValueOnce({ userId: other });
  expect(await markRead(chat, message, viewer)).toEqual({ ok: false, code: 'DRAFT_SCOPE_CHANGED' });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me');
});
it.each([new ApiError(202, undefined, 'unexpected status'), new Error('lost response')])(
  'unknown marker cannot cause automatic replay or page revalidation',
  async (error) => {
    vi.mocked(api).mockRejectedValueOnce(error);
    expect(await markRead(chat, message, viewer)).toEqual({
      ok: false,
      code: 'MESSAGE_WRITE_UNCONFIRMED',
    });
    expect(api).toHaveBeenCalledTimes(2);
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);
