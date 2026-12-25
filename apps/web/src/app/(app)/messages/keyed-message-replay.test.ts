import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { revalidatePath } from 'next/cache';
import { readKeyedMessageReplay, retryKeyedMessage } from './messaging-actions';
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const uuid = (n: string) => '0191bedb-95c0-7000-8000-00000000000' + n;
const chat = uuid('1'),
  viewer = uuid('2'),
  clientId = uuid('3'),
  message = uuid('4'),
  asset = uuid('5'),
  other = uuid('6');
const options = { expectedViewerId: viewer, clientId, mediaAssetIds: [asset, other] };
const endpoint = `/api/v1/conversations/${chat}/messages`;
const metaOptions = {
  anonymous: true,
  cache: 'no-store',
  expectedStatus: 200,
  rejectRedirect: true,
  noRetry: true,
};
const receipt = {
  id: message,
  conversationId: chat,
  senderId: viewer,
  clientId,
  body: 'original',
  media: [{ id: asset }, { id: other }],
  deletedForEveryone: false,
  editedFlag: false,
};
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer });
});
it.each([
  null,
  {},
  { capabilities: {} },
  { capabilities: { keyedMessageReplay: false } },
  { capabilities: { keyedMessageReplay: 'true' } },
  { capabilities: { keyedMessageReplay: 1 } },
])('legacy, unset, false or malformed capability permits no POST %j', async (config) => {
  vi.mocked(api).mockResolvedValueOnce(config);
  expect(await retryKeyedMessage(chat, 'original', options)).toEqual({
    ok: false,
    code: 'MESSAGE_REPLAY_UNAVAILABLE',
  });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/meta/config', metaOptions);
  expect(api).toHaveBeenCalledTimes(2);
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('fresh config read fails closed without a write', async () => {
  vi.mocked(api).mockRejectedValueOnce(new Error('config unavailable'));
  expect(await retryKeyedMessage(chat, 'original', options)).toEqual({
    ok: false,
    code: 'MESSAGE_REPLAY_UNAVAILABLE',
  });
  expect(api).toHaveBeenCalledTimes(2);
});
it('exact true permits one explicit POST with same submitted clientId/order/body and exact receipt', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ capabilities: { keyedMessageReplay: true } })
    .mockResolvedValueOnce({ message: receipt, delivered: false, requestId: other });
  expect(await retryKeyedMessage(chat, 'original', options)).toEqual({
    ok: true,
    message: receipt,
  });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/meta/config', metaOptions);
  expect(api).toHaveBeenNthCalledWith(3, endpoint, {
    method: 'POST',
    body: { body: 'original', mediaAssetIds: [asset, other], clientId },
    expectedStatus: 201,
    noRetry: true,
    rejectRedirect: true,
  });
  expect(api).toHaveBeenCalledTimes(3);
});
it('same-key conflict never substitutes a new key or confirms different receipt', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ capabilities: { keyedMessageReplay: true } })
    .mockRejectedValueOnce(new ApiError(409, undefined, 'conflict'));
  expect(await retryKeyedMessage(chat, 'original', options)).toEqual({
    ok: false,
    code: 'MESSAGE_REPLAY_CONFLICT',
  });
  expect(api).toHaveBeenCalledTimes(3);
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('retired viewer never receives config based mutation', async () => {
  vi.mocked(api).mockReset().mockResolvedValueOnce({ userId: other });
  expect(await retryKeyedMessage(chat, 'original', options)).toEqual({
    ok: false,
    code: 'DRAFT_SCOPE_CHANGED',
  });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me');
});
it('read-only capability observation itself exact, with no write', async () => {
  vi.mocked(api).mockResolvedValueOnce({ capabilities: { keyedMessageReplay: true } });
  expect(await readKeyedMessageReplay(viewer)).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewer })
    .mockResolvedValueOnce({ capabilities: { keyedMessageReplay: 'true' } });
  expect(await readKeyedMessageReplay(viewer)).toBe(false);
  expect(api).toHaveBeenCalledTimes(4);
});
