import { checkedCommentGif } from '@/lib/comment-gif-preview';
import type { Audience, CommentView, PostInsights, ReactionState } from '@/lib/types';
import { readPostPrivacyLabel } from '../post-privacy-read';
import { readPlaceLabel } from '../place-read';
import { readPollSummary, type PollRead } from '../poll-read';
import { checkedPostMedia, type PostMediaRead } from '@/lib/post-media-preview';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const audiences: readonly Audience[] = [
  'PUBLIC',
  'FOLLOWERS',
  'FRIENDS',
  'CLOSE_FRIENDS',
  'PRIVATE',
  'CUSTOM',
];
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function uuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}
function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function instant(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}
function optionalText(value: unknown): boolean {
  return value == null || typeof value === 'string';
}
export function postIdentity(value: unknown): value is string {
  return uuid(value);
}
export function checkedPost(
  raw: unknown,
  postId: string,
): {
  id: string;
  body?: string;
  audience: Audience;
  createdAt: string;
  reactionCount: number;
  attachments: PostMediaRead;
  poll?: PollRead;
  placeLabel?: string;
  privacyLabel: string;
} | null {
  const p = object(raw);
  if (
    !uuid(postId) ||
    p?.id !== postId.toLowerCase() ||
    !optionalText(p.body) ||
    typeof p.audience !== 'string' ||
    !audiences.includes(p.audience as Audience) ||
    !instant(p.createdAt) ||
    !count(p.reactionCount)
  )
    return null;
  const poll = readPollSummary(p);
  const placeLabel = readPlaceLabel(p.location);
  return {
    id: p.id,
    body: typeof p.body === 'string' && p.body.length > 0 ? p.body : undefined,
    audience: p.audience as Audience,
    createdAt: p.createdAt,
    reactionCount: p.reactionCount,
    attachments: checkedPostMedia(p.media),
    ...(poll ? { poll } : {}),
    ...(placeLabel ? { placeLabel } : {}),
    privacyLabel: readPostPrivacyLabel(p),
  };
}
export function checkedInsights(raw: unknown, postId: string): PostInsights | null {
  const p = object(raw);
  if (
    !uuid(postId) ||
    p?.postId !== postId.toLowerCase() ||
    !count(p.reactions) ||
    !count(p.comments) ||
    !count(p.shares) ||
    !count(p.reposts) ||
    !count(p.quotes) ||
    !count(p.impressions) ||
    !count(p.uniqueViewers) ||
    p.uniqueViewers > p.impressions ||
    !instant(p.asOf)
  )
    return null;
  return {
    postId: p.postId,
    reactions: p.reactions,
    comments: p.comments,
    shares: p.shares,
    reposts: p.reposts,
    quotes: p.quotes,
    impressions: p.impressions,
    uniqueViewers: p.uniqueViewers,
    asOf: p.asOf,
  };
}
export function checkedReactions(raw: unknown): ReactionState | null {
  const p = object(raw);
  if (!p || !count(p.total)) return null;
  const data = object(p.breakdown);
  if (!data) return null;
  const rows = Object.entries(data);
  if (rows.some(([key, value]) => !key.trim() || key.length > 64 || !count(value) || value === 0))
    return null;
  const sum = rows.reduce((total, [, value]) => total + (value as number), 0);
  if (!Number.isSafeInteger(sum) || sum !== p.total) return null;
  return { total: p.total, breakdown: Object.fromEntries(rows) as Record<string, number> };
}
function checkedComment(raw: unknown, postId: string): CommentView | null {
  const r = object(raw);
  if (
    !r ||
    !uuid(r.id) ||
    r.postId !== postId ||
    !uuid(r.authorId) ||
    !count(r.depth) ||
    r.depth > 3 ||
    (r.depth === 0 ? r.parentCommentId != null : !uuid(r.parentCommentId)) ||
    !optionalText(r.authorHandle) ||
    !optionalText(r.authorDisplayName) ||
    !optionalText(r.body) ||
    (r.collapsed != null && typeof r.collapsed !== 'boolean') ||
    !count(r.reactionCount) ||
    !count(r.replyCount) ||
    typeof r.pinned !== 'boolean' ||
    typeof r.isOwn !== 'boolean' ||
    typeof r.canModerate !== 'boolean' ||
    (r.state !== 'PUBLISHED' && r.state !== 'HELD' && r.state !== 'HIDDEN') ||
    !instant(r.createdAt) ||
    (r.editedAt != null && !instant(r.editedAt)) ||
    !Array.isArray(r.replies)
  )
    return null;
  const gifPreview = checkedCommentGif(r.gif, r.gifUnavailable, r.collapsed === true);
  return {
    id: r.id,
    postId,
    authorId: r.authorId,
    authorHandle: typeof r.authorHandle === 'string' ? r.authorHandle : undefined,
    authorDisplayName: typeof r.authorDisplayName === 'string' ? r.authorDisplayName : undefined,
    parentCommentId: typeof r.parentCommentId === 'string' ? r.parentCommentId : undefined,
    depth: r.depth,
    body: typeof r.body === 'string' ? r.body : undefined,
    ...(gifPreview ? { gifPreview } : {}),
    ...(typeof r.collapsed === 'boolean' ? { collapsed: r.collapsed } : {}),
    reactionCount: r.reactionCount,
    replyCount: r.replyCount,
    state: r.state,
    pinned: r.pinned,
    isOwn: r.isOwn,
    canModerate: r.canModerate,
    createdAt: r.createdAt,
    editedAt: typeof r.editedAt === 'string' ? r.editedAt : undefined,
    replies: [],
  };
}
export function checkedComments(raw: unknown, postId: string, held: boolean): CommentView[] | null {
  if (!uuid(postId) || !Array.isArray(raw)) return null;
  const canonical = postId.toLowerCase();
  const rows: CommentView[] = [];
  const seen = new Set<string>();
  for (const value of raw as unknown[]) {
    const row = checkedComment(value, canonical),
      wire = object(value);
    if (!row || !wire || seen.has(row.id)) return null;
    seen.add(row.id);
    const replies = wire.replies as unknown[];
    if (held) {
      if (
        row.state !== 'HELD' ||
        !row.canModerate ||
        replies.length !== 0 ||
        row.parentCommentId === row.id
      )
        return null;
    } else {
      if (row.depth !== 0) return null;
      const byId = new Map([[row.id, row]]);
      for (const value of replies) {
        const reply = checkedComment(value, canonical),
          wireReply = object(value);
        if (
          !reply ||
          !wireReply ||
          reply.depth === 0 ||
          seen.has(reply.id) ||
          (wireReply.replies as unknown[]).length !== 0 ||
          reply.canModerate !== row.canModerate
        )
          return null;
        seen.add(reply.id);
        byId.set(reply.id, reply);
        row.replies.push(reply);
      }
      for (const reply of row.replies) {
        const parent = reply.parentCommentId ? byId.get(reply.parentCommentId) : undefined;
        if (parent?.depth !== reply.depth - 1) return null;
      }
    }
    if (!held && rows.length && row.canModerate !== rows[0]?.canModerate) return null;
    rows.push(row);
  }
  return rows;
}
export function validCommentCursor(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 2048 &&
    /^[A-Za-z0-9_-]+$/.test(value)
  );
}
