import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { revalidatePath } from 'next/cache';
import {
  editMessage,
  forwardMessage,
  forwardTargets,
  hideMessage,
  unsendMessage,
} from './messaging-actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const uuid = (end: string) => '0191bedb-95c0-7000-8000-00000000000' + end;
const chat = uuid('1'),
  viewer = uuid('2'),
  message = uuid('3'),
  target = uuid('4'),
  second = uuid('5');
const endpoint = '/api/v1/conversations/' + chat + '/messages/' + message;
const exact = { noRetry: true, rejectRedirect: true };
const edited = {
  id: message,
  conversationId: chat,
  senderId: viewer,
  body: 'revised',
  editedFlag: true,
  deletedForEveryone: false,
};
const unconfirmed = { ok: false, code: 'MESSAGE_WRITE_UNCONFIRMED' };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer });
});
it('confirms exact own edited message and marker, once', async () => {
  vi.mocked(api).mockResolvedValueOnce(edited);
  expect(await editMessage(chat, message, ' revised ', viewer)).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(2, endpoint, {
    method: 'PATCH',
    body: { body: 'revised' },
    expectedStatus: 200,
    ...exact,
  });
  expect(api).toHaveBeenCalledTimes(2);
  expect(revalidatePath).toHaveBeenCalledWith('/messages/' + chat);
});
it.each([
  { ...edited, id: target },
  { ...edited, conversationId: target },
  { ...edited, senderId: target },
  { ...edited, body: 'previous' },
  { ...edited, editedFlag: false },
  { ...edited, deletedForEveryone: true },
  null,
])('rejects stale or malformed edit receipt without false success %j', async (receipt) => {
  vi.mocked(api).mockResolvedValueOnce(receipt);
  expect(await editMessage(chat, message, 'revised', viewer)).toEqual(unconfirmed);
  expect(api).toHaveBeenCalledTimes(2);
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('confirmed 204 unsend and durable own hide use separate endpoints', async () => {
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await unsendMessage(chat, message, viewer)).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(2, endpoint, {
    method: 'DELETE',
    expectedStatus: 204,
    ...exact,
  });
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockResolvedValueOnce(undefined);
  expect(await hideMessage(chat, message, viewer)).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(4, endpoint + '/hide', {
    method: 'POST',
    expectedStatus: 204,
    ...exact,
  });
});
it.each([
  new ApiError(202, undefined, 'wrong status'),
  new ApiError(409, undefined, 'conflict'),
  new Error('lost response'),
])('unconfirmed write never retries', async (error) => {
  vi.mocked(api).mockRejectedValueOnce(error);
  expect(await hideMessage(chat, message, viewer)).toEqual(unconfirmed);
  expect(api).toHaveBeenCalledTimes(2);
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('definite denial does not claim success', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(
      404,
      { error: { code: 'MESSAGE_NOT_FOUND', message: 'Unavailable' } },
      'Unavailable',
    ),
  );
  expect(await unsendMessage(chat, message, viewer)).toMatchObject({
    ok: false,
    code: 'MESSAGE_NOT_FOUND',
  });
});
const sent = {
  conversationId: target,
  sent: true,
  message: { id: uuid('6'), conversationId: target, senderId: viewer, deletedForEveryone: false },
  delivered: false,
  requestId: uuid('7'),
};
const refused = { conversationId: second, sent: false, delivered: false, errorCode: 'BLOCKED' };
it('partial forward confirms only exact destination outcomes without private delivery fields', async () => {
  vi.mocked(api).mockResolvedValueOnce({ items: [refused, sent] });
  expect(await forwardMessage(chat, message, [target, second], viewer)).toEqual({
    ok: true,
    outcomes: [
      { conversationId: target, sent: true },
      { conversationId: second, sent: false },
    ],
  });
  expect(api).toHaveBeenNthCalledWith(2, endpoint + '/forward', {
    method: 'POST',
    body: { conversationIds: [target, second] },
    expectedStatus: 200,
    ...exact,
  });
  expect(revalidatePath).toHaveBeenCalledWith('/messages/' + target);
  expect(revalidatePath).not.toHaveBeenCalledWith('/messages/' + second);
});
it.each(
  [
    [sent],
    [sent, sent],
    [{ ...sent, conversationId: chat }, refused],
    [{ ...sent, message: { ...sent.message, senderId: second } }, refused],
    [{ ...sent, message: { ...sent.message, conversationId: second } }, refused],
    [{ ...sent, message: null }, refused],
    [sent, { ...refused, sent: 'false' }],
  ].map((items) => [items]),
)('rejects incomplete or mismatched forward receipt %j', async (items) => {
  vi.mocked(api).mockResolvedValueOnce({ items });
  expect(await forwardMessage(chat, message, [target, second], viewer)).toEqual(unconfirmed);
  expect(api).toHaveBeenCalledTimes(2);
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('changed account gets neither another viewer destination list nor writes', async () => {
  vi.mocked(api).mockReset().mockResolvedValueOnce({ userId: second });
  expect(await forwardTargets(chat, viewer)).toEqual({ ok: false, code: 'DRAFT_SCOPE_CHANGED' });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me');
  vi.mocked(api).mockReset().mockResolvedValueOnce({ userId: second });
  expect(await editMessage(chat, message, 'revised', viewer)).toEqual({
    ok: false,
    code: 'DRAFT_SCOPE_CHANGED',
  });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me');
});
