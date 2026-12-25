import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { loadMessageHistory, messageHistoryHref, messageHistoryPosition } from './message-history';

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const chat = '0191bedb-95c0-7000-8000-000000000008';
const anchor = '2026-10-02T13:14:15.123456Z';
const token = 'opaque-message_cursor';
const items = [
  { id: 'newer', sentAt: anchor },
  { id: 'older', sentAt: anchor },
];
const historyPath = `/api/v1/conversations/${chat}/messages/page?limit=2`;
const legacyPath = `/api/v1/conversations/${chat}/messages?limit=2`;
beforeEach(() => vi.resetAllMocks());

it('follows the server cursor on a short page, even when visible timestamps are tied', async () => {
  vi.mocked(api).mockResolvedValueOnce({ items: [items[0]], nextCursor: token, totalCount: null });
  await expect(loadMessageHistory(chat, undefined, undefined, 2)).resolves.toEqual({
    ok: true,
    items: [items[0]],
    next: { kind: 'cursor', value: token },
    older: false,
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(historyPath);
});
it('uses the exact opaque token and stops only on a confirmed null cursor, even when page is full', async () => {
  vi.mocked(api).mockResolvedValueOnce({ items, nextCursor: null, totalCount: null });
  await expect(loadMessageHistory(chat, undefined, token, 2)).resolves.toEqual({
    ok: true,
    items,
    next: null,
    older: true,
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(historyPath + '&cursor=' + token);
});
it('keeps continuation on an empty signed page instead of inventing end of history', async () => {
  vi.mocked(api).mockResolvedValueOnce({ items: [], nextCursor: token, totalCount: null });
  await expect(loadMessageHistory(chat, undefined, undefined, 2)).resolves.toEqual({
    ok: true,
    items: [],
    next: { kind: 'cursor', value: token },
    older: false,
  });
});
it('keeps the original timestamp bookmark and exact fractional precision', async () => {
  vi.mocked(api).mockResolvedValueOnce(items);
  await expect(loadMessageHistory(chat, anchor, undefined, 2)).resolves.toEqual({
    ok: true,
    items,
    next: { kind: 'legacy', value: anchor },
    older: true,
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(legacyPath + '&before=' + encodeURIComponent(anchor));
});
it('first-page 404 can fall back to authorized legacy history; later cursor 404 cannot', async () => {
  vi.mocked(api)
    .mockRejectedValueOnce(new ApiError(404, undefined, 'Missing route'))
    .mockResolvedValueOnce(items);
  await expect(loadMessageHistory(chat, undefined, undefined, 2)).resolves.toMatchObject({
    ok: true,
    items,
    next: { kind: 'legacy', value: anchor },
  });
  expect(api).toHaveBeenNthCalledWith(1, historyPath);
  expect(api).toHaveBeenNthCalledWith(2, legacyPath);
  vi.mocked(api)
    .mockReset()
    .mockRejectedValueOnce(new ApiError(404, undefined, 'Not found'));
  await expect(loadMessageHistory(chat, undefined, token, 2)).rejects.toMatchObject({
    status: 404,
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(historyPath + '&cursor=' + token);
});
it('returns explicit recovery for an expired/cross-scope signed cursor; never reads legacy history', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(400, { error: { code: 'INVALID_CURSOR', message: 'Invalid cursor' } }, 'Invalid'),
  );
  await expect(loadMessageHistory(chat, undefined, token, 2)).resolves.toEqual({
    ok: false,
    reason: 'invalid',
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(historyPath + '&cursor=' + token);
});
it.each([
  { items: [], nextCursor: undefined, totalCount: null },
  { items: null, nextCursor: null, totalCount: null },
  { items: [], nextCursor: 'https://elsewhere.invalid', totalCount: null },
  { items: [], nextCursor: token, totalCount: null },
])('rejects malformed or nonadvancing signed pages (%j)', async (page) => {
  vi.mocked(api).mockResolvedValueOnce(page);
  await expect(loadMessageHistory(chat, undefined, token, 2)).rejects.toThrow(
    'Could not read message history',
  );
  expect(api).toHaveBeenCalledExactlyOnceWith(historyPath + '&cursor=' + token);
});
it.each([
  [anchor, token],
  [undefined, [token, token]],
  [undefined, 'https://elsewhere.invalid'],
  [undefined, 'x'.repeat(513)],
  ['not-a-timestamp', undefined],
])('does not fetch an invalid history position (%j, %j)', async (before, cursor) => {
  expect(messageHistoryPosition(before, cursor)).toBeNull();
  await expect(loadMessageHistory(chat, before, cursor, 2)).resolves.toEqual({
    ok: false,
    reason: 'invalid',
  });
  expect(api).not.toHaveBeenCalled();
});
it('keeps history and inbox origins separate, without interpolating a caller-supplied location', () => {
  const href = messageHistoryHref(chat, anchor, { kind: 'cursor', value: token });
  const url = new URL(href, 'https://nexora.invalid');
  expect(url.pathname).toBe('/messages/' + chat);
  expect(url.searchParams.get('inboxBefore')).toBe(anchor);
  expect(url.searchParams.get('cursor')).toBe(token);
  expect(url.searchParams.has('before')).toBe(false);
  expect(messageHistoryHref(chat, '//elsewhere.invalid', { kind: 'legacy', value: anchor })).toBe(
    '/messages/' + chat + '?before=' + encodeURIComponent(anchor),
  );
});

it('keeps a signed inbox return apart from the independent signed history cursor', () => {
  const href = new URL(
    messageHistoryHref(chat, undefined, { kind: 'cursor', value: token }, 'inbox_token'),
    'https://fixture.invalid',
  );
  expect(href.searchParams.get('cursor')).toBe(token);
  expect(href.searchParams.get('inboxCursor')).toBe('inbox_token');
  expect(href.searchParams.has('inboxBefore')).toBe(false);
});
