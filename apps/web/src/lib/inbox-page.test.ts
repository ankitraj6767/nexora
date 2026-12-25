import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { inboxNextHref, InvalidInboxCursor, loadInboxPage } from './inbox-page';

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const token = 'inbox_opaque-cursor';
const before = '2026-11-01T00:05:00.123456Z';
const first = '/api/v1/conversations/page?limit=20';
const legacy = '/api/v1/conversations?limit=20';
beforeEach(() => vi.resetAllMocks());

it('uses server continuation even if an empty conversation has no last message or the page is short', async () => {
  const items = [{ id: 'empty', createdAt: before, lastMessageAt: null }];
  vi.mocked(api).mockResolvedValueOnce({ items, nextCursor: token, totalCount: null });
  await expect(loadInboxPage(undefined, undefined, 20)).resolves.toMatchObject({
    items,
    next: { kind: 'cursor', value: token },
    older: false,
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(first);
  expect(inboxNextHref({ kind: 'cursor', value: token })).toBe('/messages?cursor=' + token);
});
it('preserves opaque signed origin and empty continuation; a full page ends on null only', async () => {
  vi.mocked(api).mockResolvedValueOnce({ items: [], nextCursor: 'next_token', totalCount: null });
  await expect(loadInboxPage(undefined, token, 20)).resolves.toMatchObject({
    items: [],
    cursor: token,
    older: true,
    next: { kind: 'cursor', value: 'next_token' },
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(first + '&cursor=' + token);
  vi.mocked(api).mockResolvedValueOnce({
    items: Array.from({ length: 20 }, () => ({ id: 'fixture' })),
    nextCursor: null,
    totalCount: null,
  });
  await expect(loadInboxPage(undefined, 'next_token', 20)).resolves.toMatchObject({
    next: null,
    older: true,
  });
});
it('retains legacy timestamp links and first-route 404 fallback only', async () => {
  const items = [{ id: 'legacy', lastMessageAt: before }];
  vi.mocked(api).mockResolvedValueOnce(items);
  await expect(loadInboxPage(before, undefined, 20)).resolves.toMatchObject({
    items,
    before,
    older: true,
    next: null,
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(legacy + '&before=' + encodeURIComponent(before));
  vi.mocked(api)
    .mockReset()
    .mockRejectedValueOnce(new ApiError(404, undefined, 'Missing'))
    .mockResolvedValueOnce(items);
  await expect(loadInboxPage(undefined, undefined, 20)).resolves.toMatchObject({
    items,
    older: false,
  });
  expect(api).toHaveBeenNthCalledWith(1, first);
  expect(api).toHaveBeenNthCalledWith(2, legacy);
  vi.mocked(api)
    .mockReset()
    .mockRejectedValueOnce(new ApiError(404, undefined, 'Missing signed page'));
  await expect(loadInboxPage(undefined, token, 20)).rejects.toMatchObject({ status: 404 });
  expect(api).toHaveBeenCalledExactlyOnceWith(first + '&cursor=' + token);
});
it('an expired or cross-viewer token never restarts the first page', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(400, { error: { code: 'INVALID_CURSOR', message: 'Invalid' } }, 'Invalid'),
  );
  await expect(loadInboxPage(undefined, token, 20)).rejects.toBeInstanceOf(InvalidInboxCursor);
  expect(api).toHaveBeenCalledExactlyOnceWith(first + '&cursor=' + token);
});
it.each([
  [before, token],
  [undefined, [token, token]],
  [undefined, '/foreign'],
  ['garbage', undefined],
])(
  'rejects malformed mixed position before any inbox read: %j %j',
  async (legacyBefore, signed) => {
    await expect(loadInboxPage(legacyBefore, signed, 20)).rejects.toBeInstanceOf(
      InvalidInboxCursor,
    );
    expect(api).not.toHaveBeenCalled();
  },
);
it.each([
  { items: null, nextCursor: null, totalCount: null },
  { items: [], nextCursor: undefined, totalCount: null },
  { items: [], nextCursor: '/foreign', totalCount: null },
  { items: [], nextCursor: token, totalCount: null },
])('rejects unconfirmed or nonadvancing page without a fallback: %j', async (page) => {
  vi.mocked(api).mockResolvedValueOnce(page);
  await expect(loadInboxPage(undefined, token, 20)).rejects.toThrow(
    'Could not read inbox continuation',
  );
  expect(api).toHaveBeenCalledExactlyOnceWith(first + '&cursor=' + token);
});
