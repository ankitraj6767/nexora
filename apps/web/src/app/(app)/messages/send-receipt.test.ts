import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { revalidatePath } from 'next/cache';
import { checkSentMessage, sendMessage } from './messaging-actions';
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
  id = uuid('4'),
  asset = uuid('5'),
  other = uuid('6');
const endpoint = '/api/v1/conversations/' + chat + '/messages';
const options = { expectedViewerId: viewer, clientId };
const receipt = {
  id,
  conversationId: chat,
  senderId: viewer,
  clientId,
  body: 'exact text',
  media: [],
  editedFlag: false,
  deletedForEveryone: false,
};
const unknown = { ok: false, code: 'MESSAGE_WRITE_UNCONFIRMED' };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer });
});
it('confirms exact own send receipt only, never discloses delivery/request details', async () => {
  vi.mocked(api).mockResolvedValueOnce({ message: receipt, delivered: false, requestId: other });
  expect(await sendMessage(chat, ' exact text ', options)).toEqual({ ok: true, message: receipt });
  expect(api).toHaveBeenNthCalledWith(2, endpoint, {
    method: 'POST',
    body: { body: 'exact text', clientId },
    expectedStatus: 201,
    noRetry: true,
    rejectRedirect: true,
  });
  expect(api).toHaveBeenCalledTimes(2);
  expect(revalidatePath).toHaveBeenCalledWith('/messages/' + chat);
});
it.each([
  null,
  { ...receipt, id: undefined },
  { ...receipt, conversationId: other },
  { ...receipt, senderId: other },
  { ...receipt, clientId: other },
  { ...receipt, body: 'other text' },
  { ...receipt, editedFlag: true },
  { ...receipt, deletedForEveryone: true },
  { ...receipt, media: [{ id: asset }] },
])('unconfirmed malformed/wrong receipt does not clear or retry %j', async (message) => {
  vi.mocked(api).mockResolvedValueOnce({ message });
  expect(await sendMessage(chat, 'exact text', options)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('voice/media-only exact ordered asset identities required, no false success', async () => {
  const voice = { ...receipt, body: undefined, media: [{ id: asset }] };
  vi.mocked(api).mockResolvedValueOnce({ message: voice });
  expect(await sendMessage(chat, '', { ...options, mediaAssetId: asset })).toEqual({
    ok: true,
    message: voice,
  });
  expect(api).toHaveBeenNthCalledWith(2, endpoint, {
    method: 'POST',
    body: { mediaAssetId: asset, clientId },
    expectedStatus: 201,
    noRetry: true,
    rejectRedirect: true,
  });
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewer })
    .mockResolvedValueOnce({ message: { ...receipt, media: [{ id: other }, { id: asset }] } });
  expect(
    await sendMessage(chat, 'exact text', { ...options, mediaAssetIds: [asset, other] }),
  ).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(4);
});
it.each([
  new ApiError(202, undefined, 'wrong status'),
  new ApiError(409, undefined, 'conflict'),
  new Error('lost response'),
])('ambiguous transport has no automatic replay', async (error) => {
  vi.mocked(api).mockRejectedValueOnce(error);
  expect(await sendMessage(chat, 'exact text', options)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
});
it('read-only exact correlation confirms actual persisted message once', async () => {
  vi.mocked(api).mockResolvedValueOnce([{ ...receipt, id: other, clientId: other }, receipt]);
  expect(await checkSentMessage(chat, 'exact text', options)).toEqual({
    ok: true,
    message: receipt,
  });
  expect(api).toHaveBeenNthCalledWith(2, endpoint + '?limit=50', {
    expectedStatus: 200,
    rejectRedirect: true,
  });
  expect(api).toHaveBeenCalledTimes(2);
  expect(revalidatePath).not.toHaveBeenCalled();
});
it.each(
  [
    [],
    [receipt, receipt],
    [{ ...receipt, body: 'changed' }],
    [{ ...receipt, clientId: other }],
  ].map((items) => [items]),
)('missing, duplicate or mismatched read remains unknown %j', async (items) => {
  vi.mocked(api).mockResolvedValueOnce(items);
  expect(await checkSentMessage(chat, 'exact text', options)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
});
it('changed account receives no write and no old message read', async () => {
  vi.mocked(api).mockReset().mockResolvedValueOnce({ userId: other });
  expect(await sendMessage(chat, 'exact text', options)).toEqual({
    ok: false,
    code: 'DRAFT_SCOPE_CHANGED',
  });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me');
  vi.mocked(api).mockReset().mockResolvedValueOnce({ userId: other });
  expect(await checkSentMessage(chat, 'exact text', options)).toEqual({
    ok: false,
    code: 'DRAFT_SCOPE_CHANGED',
  });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me');
});
