import type { Audience, PostView } from '@/lib/types';

export const RESHARE_AUDIENCES = [
  'PUBLIC',
  'FOLLOWERS',
  'FRIENDS',
  'CLOSE_FRIENDS',
  'PRIVATE',
] as const;
export type ReshareAudience = (typeof RESHARE_AUDIENCES)[number];
export type ReshareKind = 'REPOST' | 'QUOTE';
export type ReshareReceipt = {
  postId: string;
  originalId: string;
  kind: ReshareKind;
  audience: Audience;
  archived: boolean;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = [
  'TEXT',
  'IMAGE',
  'GALLERY',
  'VIDEO',
  'GIF',
  'POLL',
  'LINK',
  'REPOST',
  'QUOTE',
  'SHORT_VIDEO',
];
export const shareId = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);
export const requestedShareAudience = (value: unknown): value is ReshareAudience =>
  typeof value === 'string' && RESHARE_AUDIENCES.some((a) => a === value);
export const shareAudience = (value: unknown): value is Audience =>
  requestedShareAudience(value) || value === 'CUSTOM';
function javaWhitespace(code: number) {
  return (
    (code >= 9 && code <= 13) ||
    (code >= 28 && code <= 32) ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x2006) ||
    (code >= 0x2008 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x205f ||
    code === 0x3000
  );
}
export function canonicalQuote(body: string) {
  // Preserve the established web trim before the native Java strip/newline normalization.
  const trimmed = body.trim();
  let start = 0,
    end = trimmed.length;
  while (start < end && javaWhitespace(trimmed.charCodeAt(start))) start++;
  while (end > start && javaWhitespace(trimmed.charCodeAt(end - 1))) end--;
  return trimmed.slice(start, end).replace(/\n{3,}/g, '\n\n');
}
export function shareProfileHandle(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9_.]{1,22}[a-z0-9]$/.test(value);
}
export function shareTargetOriginal(
  target: PostView | null | undefined,
  postId: string,
  kind: ReshareKind,
): string | null {
  if (
    target?.id !== postId ||
    !shareId(postId) ||
    !KINDS.includes(target.kind) ||
    target.allowReshare !== true ||
    (target.state !== 'PUBLISHED' && target.state !== 'PENDING_APPROVAL') ||
    target.pendingApproval !== (target.state === 'PENDING_APPROVAL')
  )
    return null;
  if (kind === 'REPOST' && target.kind === 'REPOST') {
    const original = target.originalPost;
    return original?.unavailable === false && shareId(original.id) && original.id !== postId
      ? original.id
      : null;
  }
  return postId;
}
type Scope = {
  viewerId: string;
  postId: string;
  originalId: string;
  audience: ReshareAudience;
  body?: string;
};
export function exactReshareReceipt(value: unknown, scope: Scope): ReshareReceipt | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as PostView,
    kind = scope.body === undefined ? 'REPOST' : 'QUOTE';
  if (
    !shareId(row.id) ||
    row.id === scope.postId ||
    row.id === scope.originalId ||
    row.authorId !== scope.viewerId ||
    row.isOwn !== true ||
    row.authorPage != null ||
    row.communityId != null ||
    row.kind !== kind ||
    row.state !== 'PUBLISHED' ||
    row.pendingApproval !== false ||
    row.scheduledFor != null ||
    row.originalPost?.id !== scope.originalId ||
    row.originalPost.unavailable !== false ||
    !shareAudience(row.audience)
  )
    return null;
  if (kind === 'QUOTE') {
    // New quotes obey the requested audience and the author's current (possibly narrower) ceiling.
    if (
      row.body !== scope.body ||
      row.archivedAt != null ||
      !requestedShareAudience(row.audience) ||
      RESHARE_AUDIENCES.indexOf(row.audience) < RESHARE_AUDIENCES.indexOf(scope.audience)
    )
      return null;
  } else if (
    row.body != null ||
    (row.archivedAt != null &&
      (typeof row.archivedAt !== 'string' || !Number.isFinite(Date.parse(row.archivedAt))))
  )
    return null;
  // Existing reposts are returned unchanged, including stored audience and archived state.
  return {
    postId: row.id,
    originalId: scope.originalId,
    kind,
    audience: row.audience,
    archived: row.archivedAt != null,
  };
}
export function matchesReshareSummary(value: unknown, scope: Scope): value is ReshareReceipt {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as ReshareReceipt,
    kind = scope.body === undefined ? 'REPOST' : 'QUOTE';
  return (
    shareId(r.postId) &&
    r.postId !== scope.postId &&
    r.postId !== scope.originalId &&
    r.originalId === scope.originalId &&
    r.kind === kind &&
    shareAudience(r.audience) &&
    typeof r.archived === 'boolean' &&
    (kind === 'REPOST' ||
      (!r.archived &&
        requestedShareAudience(r.audience) &&
        RESHARE_AUDIENCES.indexOf(r.audience) >= RESHARE_AUDIENCES.indexOf(scope.audience)))
  );
}
