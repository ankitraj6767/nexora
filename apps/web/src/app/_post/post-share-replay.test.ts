import { beforeEach, expect, it, vi } from 'vitest';
import { absoluteUrl } from '@/lib/seo';
import {
  sendMessage,
  checkSentMessage,
  retryKeyedMessage,
  readKeyedMessageReplay,
} from '../(app)/messages/messaging-actions';
import {
  sendPostToConversation,
  checkPostToConversation,
  retryPostToConversation,
} from './post-actions';
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('../(app)/messages/messaging-actions', () => ({
  sendMessage: vi.fn(),
  checkSentMessage: vi.fn(),
  retryKeyedMessage: vi.fn(),
  readKeyedMessageReplay: vi.fn(),
}));
const uuid = (n: string) => '0191bedb-95c0-7000-8000-00000000000' + n;
const post = uuid('1'),
  chat = uuid('2'),
  viewer = uuid('3'),
  clientId = uuid('4');
const link = absoluteUrl('/p/' + post),
  options = { expectedViewerId: viewer, clientId };
beforeEach(() => vi.resetAllMocks());
it('initial post share sends exact canonical immutable link, no copy of private body', async () => {
  vi.mocked(sendMessage).mockResolvedValueOnce({ ok: true });
  expect(await sendPostToConversation(post, chat, viewer, clientId, link)).toEqual({ ok: true });
  expect(sendMessage).toHaveBeenCalledExactlyOnceWith(chat, link, options);
});
it('lost response is checked by exact same key and authorized canonical link only', async () => {
  vi.mocked(checkSentMessage).mockResolvedValueOnce({
    ok: false,
    code: 'MESSAGE_WRITE_UNCONFIRMED',
  });
  vi.mocked(readKeyedMessageReplay).mockResolvedValueOnce(true);
  expect(await checkPostToConversation(post, chat, viewer, clientId, link)).toEqual({
    ok: false,
    code: 'MESSAGE_WRITE_UNCONFIRMED',
    replayAvailable: true,
  });
  expect(checkSentMessage).toHaveBeenCalledExactlyOnceWith(chat, link, options);
  expect(retryKeyedMessage).not.toHaveBeenCalled();
});
it('explicit retry delegates to fresh capability gate with exact original target, link and key', async () => {
  vi.mocked(retryKeyedMessage).mockResolvedValueOnce({ ok: true });
  expect(await retryPostToConversation(post, chat, viewer, clientId, link)).toEqual({ ok: true });
  expect(retryKeyedMessage).toHaveBeenCalledExactlyOnceWith(chat, link, options);
  expect(sendMessage).not.toHaveBeenCalled();
});
it('changed origin or post link cannot replay a different message', async () => {
  expect(
    await retryPostToConversation(post, chat, viewer, clientId, 'https://wrong.invalid/p/' + post),
  ).toEqual({ ok: false, code: 'MESSAGE_REPLAY_UNAVAILABLE' });
  expect(retryKeyedMessage).not.toHaveBeenCalled();
});
