import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { revalidatePath } from 'next/cache';
import { setReaction } from './post-actions';
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));
vi.mock('../(app)/messages/messaging-actions', () => ({
  sendMessage: vi.fn(),
  checkSentMessage: vi.fn(),
  retryKeyedMessage: vi.fn(),
  readKeyedMessageReplay: vi.fn(),
}));
const post = '0191bedb-95c0-7000-8000-000000000001',
  viewer = '0191bedb-95c0-7000-8000-000000000002',
  other = '0191bedb-95c0-7000-8000-000000000003';
const endpoint = `/api/v1/reactions/POST/${post}`;
const exact = { expectedStatus: 200, noRetry: true, rejectRedirect: true };
const confirmed = { total: 2, breakdown: { LOVE: 1, LIKE: 1 }, ownReaction: 'LOVE' };
const unknown = { ok: false, code: 'POST_REACTION_UNCONFIRMED' };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer });
});
it('exact desired own reaction and aggregate count, no competing feed refresh', async () => {
  vi.mocked(api).mockResolvedValueOnce(confirmed);
  expect(await setReaction(post, 'LOVE', viewer)).toEqual({ ok: true, state: confirmed });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', {
    expectedStatus: 200,
    rejectRedirect: true,
  });
  expect(api).toHaveBeenNthCalledWith(2, endpoint, {
    method: 'PUT',
    body: { reactionType: 'LOVE' },
    ...exact,
  });
  expect(api).toHaveBeenCalledTimes(2);
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('exact removal keeps other participant count', async () => {
  vi.mocked(api).mockResolvedValueOnce({ total: 1, breakdown: { LIKE: 1 }, ownReaction: null });
  expect(await setReaction(post, null, viewer)).toEqual({
    ok: true,
    state: { total: 1, breakdown: { LIKE: 1 } },
  });
  expect(api).toHaveBeenNthCalledWith(2, endpoint, { method: 'DELETE', ...exact });
});
it.each([
  null,
  {},
  { ...confirmed, ownReaction: 'LIKE' },
  { ...confirmed, total: -1 },
  { ...confirmed, total: 3 },
  { ...confirmed, breakdown: { LIKE: 2 } },
  { ...confirmed, breakdown: { LIKE: 3, LOVE: -1 } },
  { ...confirmed, breakdown: null },
])(
  'wrong, malformed or contradictory confirmation never moves confirmed count %j',
  async (receipt) => {
    vi.mocked(api).mockResolvedValueOnce(receipt);
    expect(await setReaction(post, 'LOVE', viewer)).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(2);
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);
it.each([
  new ApiError(202, undefined, 'wrong status'),
  new ApiError(404, undefined, 'stale post'),
  new ApiError(409, undefined, 'conflict'),
  new Error('lost'),
])('unknown reaction no automatic replay', async (error) => {
  vi.mocked(api).mockRejectedValueOnce(error);
  expect(await setReaction(post, 'LOVE', viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
});
it('definite refusal preserves server denial', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Unavailable' } }, 'Unavailable'),
  );
  expect(await setReaction(post, 'LOVE', viewer)).toEqual({
    ok: false,
    code: 'FORBIDDEN',
    error: 'Unavailable',
  });
});
it('changed viewer receives no write from retired widget', async () => {
  vi.mocked(api).mockReset().mockResolvedValueOnce({ userId: other });
  expect(await setReaction(post, 'LOVE', viewer)).toEqual({
    ok: false,
    code: 'POST_REACTION_SCOPE_CHANGED',
  });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me', {
    expectedStatus: 200,
    rejectRedirect: true,
  });
});
