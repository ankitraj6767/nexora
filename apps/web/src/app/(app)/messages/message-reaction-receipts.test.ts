import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { reactToMessage, unreactToMessage } from './messaging-actions';
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const uuid = (n: string) => '0191bedb-95c0-7000-8000-00000000000' + n;
const chat = uuid('1'),
  viewer = uuid('2'),
  id = uuid('3'),
  other = uuid('4');
const endpoint = `/api/v1/reactions/MESSAGE/${id}`;
const confirmed = { total: 2, breakdown: { LOVE: 1, LIKE: 1 }, ownReaction: 'LOVE' };
const unknown = { ok: false, code: 'MESSAGE_WRITE_UNCONFIRMED' };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer });
});
it('exact own desired reaction and authoritative aggregate count', async () => {
  vi.mocked(api).mockResolvedValueOnce(confirmed);
  expect(await reactToMessage(chat, id, 'LOVE', viewer)).toEqual({
    ok: true,
    count: 2,
    own: 'LOVE',
  });
  expect(api).toHaveBeenNthCalledWith(2, endpoint, {
    method: 'PUT',
    body: { reactionType: 'LOVE' },
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
  });
  expect(api).toHaveBeenCalledTimes(2);
});
it('removal confirms null own but retains other participant count', async () => {
  vi.mocked(api).mockResolvedValueOnce({ total: 1, breakdown: { LIKE: 1 } });
  expect(await unreactToMessage(chat, id, viewer)).toEqual({ ok: true, count: 1, own: null });
  expect(api).toHaveBeenNthCalledWith(2, endpoint, {
    method: 'DELETE',
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
  });
});
it.each([
  null,
  { ...confirmed, ownReaction: 'LIKE' },
  { ...confirmed, total: 0 },
  { ...confirmed, total: 3 },
  { ...confirmed, breakdown: { LOVE: -1, LIKE: 3 } },
  { ...confirmed, breakdown: { LIKE: 2 } },
  { ...confirmed, total: 2.5 },
  { ...confirmed, breakdown: null },
])('malformed or mismatched receipt cannot falsely confirm %j', async (receipt) => {
  vi.mocked(api).mockResolvedValueOnce(receipt);
  expect(await reactToMessage(chat, id, 'LOVE', viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
});
it('ambiguous transport no replay, definite 404 not confirmed', async () => {
  vi.mocked(api).mockRejectedValueOnce(new Error('lost response'));
  expect(await reactToMessage(chat, id, 'LOVE', viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewer })
    .mockRejectedValueOnce(
      new ApiError(404, { error: { code: 'NOT_FOUND', message: 'Unavailable' } }, 'Unavailable'),
    );
  expect(await unreactToMessage(chat, id, viewer)).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  expect(api).toHaveBeenCalledTimes(4);
});
it('changed current account cannot write from stale reaction control', async () => {
  vi.mocked(api).mockReset().mockResolvedValueOnce({ userId: other });
  expect(await reactToMessage(chat, id, 'LOVE', viewer)).toEqual({
    ok: false,
    code: 'DRAFT_SCOPE_CHANGED',
  });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me');
});
