import { isUuid } from '../../post-receipt';
import { instantKey } from '../../scheduled/scheduled-receipt';
export const AUDIENCES = ['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS', 'PRIVATE'] as const;
export type StandaloneAudience = (typeof AUDIENCES)[number];
export const AUDIENCE_LABEL = {
  PUBLIC: 'Public',
  FOLLOWERS: 'Followers',
  FRIENDS: 'Friends',
  CLOSE_FRIENDS: 'Close friends',
  PRIVATE: 'Only me',
};
const KINDS = ['TEXT', 'IMAGE', 'GALLERY', 'VIDEO', 'GIF', 'POLL', 'LINK'];
export type AudiencePost = {
  id: string;
  owner: string;
  audience: StandaloneAudience;
  kind: string;
  body: string | null;
  mediaIds: string[];
  createdAt: string;
  editedAt: string | null;
};
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
export function validAudience(raw: unknown): raw is StandaloneAudience {
  return AUDIENCES.some((a) => a === raw);
}
export function checkedAudiencePost(raw: unknown, id: string, owner: string): AudiencePost | null {
  const p = object(raw),
    created = instantKey(p?.createdAt),
    edited = instantKey(p?.editedAt);
  if (
    !p ||
    !isUuid(id) ||
    !isUuid(owner) ||
    p.id !== id ||
    p.authorId !== owner ||
    p.isOwn !== true ||
    p.viewerCanChangeStandaloneAudience !== true ||
    p.state !== 'PUBLISHED' ||
    p.pendingApproval !== false ||
    p.authorPage != null ||
    p.communityId != null ||
    p.communityRemoval != null ||
    p.originalPost != null ||
    p.scheduledFor != null ||
    p.archivedAt != null ||
    typeof p.kind !== 'string' ||
    !KINDS.includes(p.kind) ||
    !validAudience(p.audience) ||
    (p.body != null && typeof p.body !== 'string') ||
    !created ||
    (p.editedAt != null && (!edited || edited < created)) ||
    !Array.isArray(p.media) ||
    p.media.length > 50
  )
    return null;
  const mediaIds: string[] = [],
    seen = new Set<string>();
  for (const media of p.media) {
    const id = object(media)?.id;
    if (!isUuid(id) || seen.has(id.toLowerCase())) return null;
    seen.add(id.toLowerCase());
    mediaIds.push(id);
  }
  return {
    id,
    owner,
    audience: p.audience,
    kind: p.kind,
    body: typeof p.body === 'string' ? p.body : null,
    mediaIds,
    createdAt: created,
    editedAt: edited,
  };
}
function samePost(a: AudiencePost, b: AudiencePost) {
  return (
    a.id === b.id &&
    a.owner === b.owner &&
    a.kind === b.kind &&
    a.body === b.body &&
    a.createdAt === b.createdAt &&
    a.editedAt === b.editedAt &&
    Array.isArray(a.mediaIds) &&
    a.mediaIds.length === b.mediaIds.length &&
    a.mediaIds.every((id, i) => id === b.mediaIds[i])
  );
}
export function sameSnapshot(a: AudiencePost, b: AudiencePost) {
  return samePost(a, b) && a.audience === b.audience;
}
export function exactAudienceChange(
  base: AudiencePost,
  receipt: AudiencePost,
  selected: StandaloneAudience,
) {
  // The native ceiling can narrow the requested comparable tier, never return a broader tier.
  return (
    samePost(base, receipt) && AUDIENCES.indexOf(receipt.audience) >= AUDIENCES.indexOf(selected)
  );
}
