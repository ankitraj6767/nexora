import { expect, it } from 'vitest';
import {
  checkedPost,
  checkedInsights,
  checkedReactions,
  checkedComments,
  validCommentCursor,
} from './insights-receipt';
const postId = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const root = '00000000-0000-4000-8000-000000000003';
const reply = '00000000-0000-4000-8000-000000000004';
const nested = '00000000-0000-4000-8000-000000000005';
const date = '2026-12-25T00:00:00.123456Z';
const post = {
  id: postId,
  body: 'Synthetic caption',
  audience: 'PRIVATE',
  createdAt: date,
  reactionCount: 3,
};
const insight = {
  postId,
  reactions: 3,
  comments: 2,
  shares: 1,
  reposts: 2,
  quotes: 0,
  impressions: 4,
  uniqueViewers: 3,
  asOf: date,
};
const comment = {
  id: root,
  postId,
  authorId: other,
  depth: 0,
  body: 'Synthetic comment',
  reactionCount: 0,
  replyCount: 0,
  state: 'PUBLISHED',
  pinned: false,
  isOwn: false,
  canModerate: true,
  createdAt: date,
  replies: [],
};
it('exact post identity and legitimate media-only body, no public default', () => {
  expect(checkedPost(post, postId)).toEqual({
    ...post,
    attachments: { status: 'unavailable' },
    privacyLabel: 'Reply and reshare settings unavailable.',
  });
  expect(checkedPost({ ...post, media: [] }, postId)?.attachments).toEqual({
    status: 'ready',
    items: [],
  });
  expect(checkedPost({ ...post, body: null }, postId)?.body).toBeUndefined();
  expect(checkedPost({ ...post, id: other }, postId)).toBeNull();
  expect(checkedPost({ ...post, audience: null }, postId)).toBeNull();
  expect(checkedPost({ ...post, createdAt: '2026' }, postId)).toBeNull();
});
it('exact post analytics allows honest shares counter drift but rejects foreign/negative/missing/over-estimated values', () => {
  expect(checkedInsights(insight, postId)).toEqual(insight);
  expect(checkedInsights({ ...insight, postId: other }, postId)).toBeNull();
  expect(checkedInsights({ ...insight, reactions: -1 }, postId)).toBeNull();
  expect(checkedInsights({ ...insight, uniqueViewers: 5 }, postId)).toBeNull();
  expect(checkedInsights({ ...insight, asOf: 'not-date' }, postId)).toBeNull();
});
it('reaction mix must be exact count sum, zero only when authoritative empty', () => {
  expect(checkedReactions({ total: 0, breakdown: {} })).toEqual({ total: 0, breakdown: {} });
  expect(checkedReactions({ total: 3, breakdown: { LIKE: 2, LOVE: 1 } })).toEqual({
    total: 3,
    breakdown: { LIKE: 2, LOVE: 1 },
  });
  expect(checkedReactions({ total: 3, breakdown: { LIKE: 2 } })).toBeNull();
  expect(checkedReactions(null)).toBeNull();
  expect(checkedReactions({ total: 0, breakdown: { LIKE: 0 } })).toBeNull();
});
it('backend flattened depth-two descendants accept exact visible ancestry independent of reply order', () => {
  const a = { ...comment, id: reply, parentCommentId: root, depth: 1 };
  const b = { ...comment, id: nested, parentCommentId: reply, depth: 2 };
  const valid = checkedComments([{ ...comment, replies: [b, a] }], postId, false);
  expect(valid?.[0]?.replies.map((r) => r.id)).toEqual([nested, reply]);
});
it.each([
  [{ ...comment, postId: other }],
  [{ ...comment, canModerate: 'true' }],
  [{ ...comment, parentCommentId: reply }],
  [{ ...comment, replies: [{ ...comment, id: reply, depth: 1, parentCommentId: other }] }],
  [{ ...comment, replies: [{ ...comment, id: reply, depth: 2, parentCommentId: root }] }],
  [{ ...comment, replies: [{ ...comment, id: root, depth: 1, parentCommentId: root }] }],
  [
    {
      ...comment,
      replies: [{ ...comment, id: reply, postId: other, depth: 1, parentCommentId: root }],
    },
  ],
  [
    {
      ...comment,
      replies: [{ ...comment, id: reply, depth: 1, parentCommentId: root, canModerate: false }],
    },
  ],
])('incorrect comment scope or ancestry must not render controls %j', (raw) =>
  expect(checkedComments([raw], postId, false)).toBeNull(),
);
it('held queue exact authorization flag/state with flat reply whose parent may not itself be held', () => {
  const held = { ...comment, id: reply, depth: 1, parentCommentId: root, state: 'HELD' };
  expect(checkedComments([held], postId, true)?.[0]?.id).toBe(reply);
  expect(checkedComments([{ ...held, canModerate: false }], postId, true)).toBeNull();
  expect(checkedComments([comment], postId, true)).toBeNull();
  expect(checkedComments([], postId, true)).toEqual([]);
  expect(checkedComments(null, postId, true)).toBeNull();
});
it('signed cursor shape is preserved opaque, malformed/multivalue never linked', () => {
  expect(validCommentCursor('aBC_123-xyz')).toBe(true);
  expect(validCommentCursor('')).toBe(false);
  expect(validCommentCursor('a/b?c')).toBe(false);
  expect(validCommentCursor(['abc'])).toBe(false);
});
it('authorized per-post GIF-only read preserves exact animated original; collapsed rows never reveal it', () => {
  const media = {
    id: other,
    kind: 'GIF',
    status: 'READY',
    contentType: 'image/gif',
    renditions: [
      {
        variant: 'ORIGINAL',
        contentType: 'image/gif',
        url: 'https://media.example.test/comment.gif?sig=fixture',
        expiresAt: '2099-01-01T00:00:00Z',
      },
    ],
  };
  const raw = { ...comment, body: '', gif: media };
  expect(checkedComments([raw], postId, false)?.[0]?.gifPreview).toMatchObject({
    status: 'available',
    url: media.renditions[0]?.url,
  });
  expect(
    checkedComments([{ ...raw, body: null, collapsed: true }], postId, false)?.[0]?.gifPreview,
  ).toBeUndefined();
  expect(checkedComments([{ ...raw, postId: other }], postId, false)).toBeNull();
});
