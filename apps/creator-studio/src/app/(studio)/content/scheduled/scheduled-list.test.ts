import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedScheduledPage, readScheduledList } from './scheduled-list';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '00000000-0000-4000-8000-000000000001';
const id = '00000000-0000-4000-8000-000000000002';
const other = '00000000-0000-4000-8000-000000000003';
const item = {
  id,
  authorId: owner,
  state: 'SCHEDULED',
  isOwn: true,
  pendingApproval: false,
  scheduledFor: '2026-12-30T00:00:00.123456Z',
  audience: 'PRIVATE',
  body: 'Synthetic scheduled caption',
};
const page = { items: [item], nextCursor: 'abc_123-xy', totalCount: null };
beforeEach(() => vi.resetAllMocks());
it('native exact own profile and scheduled page, body/cursor unchanged', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: owner, isSelf: true }).mockResolvedValueOnce(page);
  expect(await readScheduledList('previous_cursor')).toEqual({
    status: 'ready',
    ownerId: owner,
    page: {
      items: [
        {
          postId: id,
          scheduledFor: item.scheduledFor,
          audience: 'PRIVATE',
          body: item.body,
          privacyLabel: 'Reply and reshare settings unavailable.',
          mediaLabel: 'Media summary unavailable.',
        },
      ],
      nextCursor: page.nextCursor,
    },
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(api).toHaveBeenNthCalledWith(
    2,
    '/api/v1/posts/scheduled?limit=20&cursor=previous_cursor',
    { expectedStatus: 200, cache: 'no-store' },
  );
});
it('exact full nanosecond ordering, equal time then UUID, rejects reordered queue', () => {
  const a = { ...item, id: other, scheduledFor: '2026-12-30T00:00:00.123456Z' };
  const b = { ...item, id, scheduledFor: '2026-12-30T00:00:00.123457Z' };
  expect(checkedScheduledPage({ items: [a, b] }, owner)?.items.map((x) => x.postId)).toEqual([
    other,
    id,
  ]);
  expect(checkedScheduledPage({ items: [b, a] }, owner)).toBeNull();
  expect(checkedScheduledPage({ items: [{ ...a, id }, a] }, owner)?.items).toHaveLength(2);
  expect(checkedScheduledPage({ items: [a, { ...a, id }] }, owner)).toBeNull();
});
it.each([
  null,
  { items: [{ ...item, authorId: other }] },
  { items: [{ ...item, authorId: null, authorPage: { pageId: other } }] },
  { items: [{ ...item, communityId: other }] },
  { items: [{ ...item, state: 'PUBLISHED' }] },
  { items: [{ ...item, isOwn: false }] },
  { items: [{ ...item, pendingApproval: true }] },
  { items: [{ ...item, scheduledFor: '2026-02-30T00:00:00Z' }] },
  { items: [{ ...item, scheduledFor: null }] },
  { items: [item, item] },
  { items: [item], nextCursor: 'bad/value' },
  { items: [item], totalCount: 0 },
])('wrong actor/state/order/time or cursor cannot render an actionable card %j', (raw) =>
  expect(checkedScheduledPage(raw, owner)).toBeNull(),
);
it('real empty and filtered empty with next cursor remain distinct', () => {
  expect(checkedScheduledPage({ items: [], nextCursor: null, totalCount: null }, owner)).toEqual({
    items: [],
    nextCursor: null,
  });
  expect(checkedScheduledPage({ items: [], nextCursor: 'later_cursor' }, owner)).toEqual({
    items: [],
    nextCursor: 'later_cursor',
  });
});
it('invalid actor or cursor sends no scheduled list; expired native cursor permits recovery; native403 distinct', async () => {
  expect((await readScheduledList('bad/value')).status).toBe('unavailable');
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce({ userId: owner, isSelf: false });
  expect((await readScheduledList(undefined)).status).toBe('unavailable');
  expect(api).toHaveBeenCalledOnce();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner, isSelf: true })
    .mockRejectedValueOnce(
      new ApiError(400, { error: { code: 'INVALID_CURSOR', message: 'invalid' } }, ''),
    );
  expect(await readScheduledList('stale-fixture')).toEqual({
    status: 'unavailable',
    error: 'This scheduled page is no longer available. Return to the first page.',
  });
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner, isSelf: true })
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
    );
  expect((await readScheduledList(undefined)).status).toBe('denied');
});
it('repeated next cursor is unavailable rather than infinite navigation', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: owner, isSelf: true }).mockResolvedValueOnce(page);
  expect((await readScheduledList(page.nextCursor)).status).toBe('unavailable');
});

it('queue reads only exact saved privacy and textual place; no coordinate payload', () => {
  const ready = checkedScheduledPage(
    {
      items: [
        {
          ...item,
          replySettings: 'NO_ONE',
          media: [{ id: other, kind: 'IMAGE', status: 'PROCESSING' }],
          allowReshare: false,
          location: { name: 'Synthetic plaza', lat: 12.123, lon: 34.456 },
        },
      ],
    },
    owner,
  )?.items[0];
  expect(ready?.privacyLabel).toBe('Reply setting: No other people. Reshare setting: Not allowed.');
  expect(ready?.placeLabel).toBe('Place: Synthetic plaza');
  expect(ready?.mediaLabel).toBe('Media returned: 1 · Processing: 1');
  expect(ready).not.toHaveProperty('location');
  expect(JSON.stringify(ready)).not.toContain('12.123');
  const unavailable = checkedScheduledPage(
    {
      items: [
        {
          ...item,
          replySettings: 'EVERYONE',
          allowReshare: 'false',
          location: { lat: 12.123, lon: 34.456 },
        },
      ],
    },
    owner,
  )?.items[0];
  expect(unavailable?.privacyLabel).toBe('Reply and reshare settings unavailable.');
  expect(unavailable?.placeLabel).toBe('A location is attached; coordinates are not shown here.');
});
