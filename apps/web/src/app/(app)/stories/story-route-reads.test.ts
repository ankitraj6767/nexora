import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { getViewer } from '@/lib/viewer';
import {
  exactCurrentHighlight,
  exactCurrentStory,
  exactStoryAuthorFrames,
  exactStoryTray,
} from '@/lib/story-route-receipt';
import {
  readStoryAuthor,
  readStoryById,
  readStoryHighlight,
  readStoryTray,
} from './story-route-reads';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('@/lib/viewer', () => ({ getViewer: vi.fn() }));
const viewer = '11111111-1111-4111-8111-111111111111',
  author = '22222222-2222-4222-8222-222222222222',
  id = '33333333-3333-4333-8333-333333333333',
  next = '44444444-4444-4444-8444-444444444444',
  highlightId = '55555555-5555-4555-8555-555555555555';
const frame = {
  id,
  authorId: author,
  authorHandle: 'fixture.author',
  authorDisplayName: 'Fixture author',
  kind: 'TEXT',
  audience: 'FRIENDS',
  textBody: 'Synthetic visible content',
  viewerHasViewed: false,
  reactionCount: 0,
  createdAt: '2026-12-27T01:00:00.123456788Z',
  expiresAt: '2026-12-28T01:00:00Z',
  stickers: [],
};
const second = { ...frame, id: next, createdAt: '2026-12-27T01:00:00.123456789Z' };
const own = { ...frame, authorId: viewer, viewCount: 0, viewerHasViewed: true };
const tray = {
  authorId: author,
  authorHandle: 'fixture.author',
  authorDisplayName: 'Fixture author',
  storyCount: 2,
  unwatchedCount: 1,
  newestAt: second.createdAt,
  isSelf: false,
};
const ownTray = {
  ...tray,
  authorId: viewer,
  authorHandle: 'fixture.owner',
  unwatchedCount: 0,
  isSelf: true,
};
const highlight = {
  id: highlightId,
  ownerId: author,
  title: 'Visible fixture highlight',
  position: 0,
  storyCount: 2,
  cover: { storyId: next, kind: 'TEXT' },
  createdAt: frame.createdAt,
  updatedAt: second.createdAt,
};
const detail = { highlight, stories: [second, frame] };
const scope = { expectedStatus: 200, noRetry: true, rejectRedirect: true };
const reads = [
  ['tray', () => readStoryTray(), '/api/v1/stories/tray', []],
  ['author', () => readStoryAuthor(author), `/api/v1/stories/users/${author}`, [frame, second]],
  ['by id', () => readStoryById(id), `/api/v1/stories/${id}`, frame],
  [
    'highlight',
    () => readStoryHighlight(highlightId),
    `/api/v1/stories/highlights/${highlightId}`,
    detail,
  ],
] as const;
function actor() {
  vi.mocked(getViewer).mockResolvedValue({ kind: 'signed-in', me: { userId: viewer } });
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer });
}
beforeEach(() => vi.resetAllMocks());
it.each(reads)(
  'native %s exact current actor, current scope and receipt before data',
  async (_name, read, path, value) => {
    actor();
    vi.mocked(api).mockResolvedValueOnce(value);
    expect(await read()).toEqual({ kind: 'ready', viewerId: viewer, value });
    expect(vi.mocked(api).mock.calls).toEqual([
      ['/api/v1/users/me', scope],
      [path, scope],
    ]);
  },
);
it.each(reads)(
  'unavailable or mismatched current actor %s never reads native story data',
  async (_name, read) => {
    vi.mocked(getViewer).mockRejectedValueOnce(new Error('fixture outage'));
    expect(await read()).toEqual({ kind: 'unavailable' });
    expect(api).not.toHaveBeenCalled();
    vi.mocked(getViewer).mockResolvedValueOnce({ kind: 'anonymous' });
    expect(await read()).toEqual({ kind: 'unavailable' });
    expect(api).not.toHaveBeenCalled();
    vi.mocked(getViewer).mockResolvedValueOnce({
      kind: 'signed-in',
      me: { userId: viewer },
    });
    vi.mocked(api).mockResolvedValueOnce({ userId: author });
    expect(await read()).toEqual({ kind: 'unavailable' });
    expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me', scope);
  },
);
it.each([404, 410])(
  'native %s permission/expiry remains indistinguishable story absence, no fallback',
  async (status) => {
    actor();
    vi.mocked(api).mockRejectedValueOnce(new ApiError(status, undefined, 'fixture'));
    expect(await readStoryById(id)).toEqual({ kind: 'hidden' });
    expect(api).toHaveBeenCalledTimes(2);
  },
);
it('native dependency/malformed result never mistaken for empty or hidden', async () => {
  actor();
  vi.mocked(api).mockRejectedValueOnce(new ApiError(503, undefined, 'fixture'));
  expect(await readStoryTray()).toEqual({ kind: 'unavailable' });
  vi.resetAllMocks();
  actor();
  vi.mocked(api).mockResolvedValueOnce({ storyCount: 0 });
  expect(await readStoryTray()).toEqual({ kind: 'unavailable' });
});
it('invalid route IDs never read actor/content and exact mismatched selected ID does not render', async () => {
  expect(await readStoryAuthor('bad')).toEqual({ kind: 'hidden' });
  expect(await readStoryById('bad')).toEqual({ kind: 'hidden' });
  expect(await readStoryHighlight('bad')).toEqual({ kind: 'hidden' });
  expect(api).not.toHaveBeenCalled();
  actor();
  vi.mocked(api).mockResolvedValueOnce(second);
  expect(await readStoryById(id)).toEqual({ kind: 'unavailable' });
});
it('tray preserves native own/unwatched/newest grouping, unique authors and no raw fields', () => {
  expect(exactStoryTray([{ ...ownTray, unused: 'private fixture' }, tray], viewer)).toEqual([
    ownTray,
    tray,
  ]);
  expect(exactStoryTray([], viewer)).toEqual([]);
  for (const o of [
    [tray, ownTray],
    [tray, tray],
    [{ ...tray, isSelf: true }],
    [{ ...ownTray, unwatchedCount: 1 }],
    [{ ...tray, unwatchedCount: 3 }],
    [{ ...tray, storyCount: 0 }],
    [{ ...tray, authorHandle: 'unknown/path' }],
  ])
    expect(exactStoryTray(o, viewer)).toBeNull();
});
it('current native selected owner-only count shape; own expired frame remains readable, foreign own-count stale receipt rejected', () => {
  expect(exactCurrentStory(own, viewer, { id })).toEqual(own);
  expect(exactCurrentStory(frame, viewer, { id, author })).toEqual(frame);
  expect(exactCurrentStory({ ...frame, viewCount: 2 }, viewer)).toBeNull();
  expect(exactCurrentStory({ ...own, viewCount: undefined }, viewer)).toBeNull();
  expect(exactCurrentStory({ ...own, viewerHasViewed: false }, viewer)).toBeNull();
  expect(exactCurrentStory(frame, viewer, { id: next })).toBeNull();
  expect(exactCurrentStory(frame, viewer, { author: viewer })).toBeNull();
});
it('author frames follow native oldest-first exact timestamps and UUID ties, preserve genuine empty', () => {
  expect(exactStoryAuthorFrames([frame, second], viewer, author)).toEqual([frame, second]);
  expect(exactStoryAuthorFrames([], viewer, author)).toEqual([]);
  expect(exactStoryAuthorFrames([second, frame], viewer, author)).toBeNull();
  expect(exactStoryAuthorFrames([frame, frame], viewer, author)).toBeNull();
  expect(exactStoryAuthorFrames([own], viewer, author)).toBeNull();
});
it('highlight preserves user-selected sequence instead of sorting, no foreign audience or foreign empty owner action', () => {
  expect(exactCurrentHighlight(detail, viewer, highlightId)).toEqual(detail);
  expect(
    exactCurrentHighlight(
      { ...detail, highlight: { ...highlight, audience: 'PUBLIC' } },
      viewer,
      highlightId,
    ),
  ).toBeNull();
  expect(
    exactCurrentHighlight(
      { ...detail, highlight: { ...highlight, storyCount: 0, cover: null }, stories: [] },
      viewer,
      highlightId,
    ),
  ).toBeNull();
  expect(
    exactCurrentHighlight(
      {
        ...detail,
        highlight: {
          ...highlight,
          ownerId: viewer,
          audience: 'FRIENDS',
          storyCount: 0,
          cover: null,
        },
        stories: [],
      },
      viewer,
      highlightId,
    )?.stories,
  ).toEqual([]);
  expect(
    exactCurrentHighlight({ ...detail, stories: [second, own] }, viewer, highlightId),
  ).toBeNull();
  expect(
    exactCurrentHighlight(
      { ...detail, highlight: { ...highlight, cover: { storyId: viewer } } },
      viewer,
      highlightId,
    ),
  ).toBeNull();
});
