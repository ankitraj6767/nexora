/** Native standalone mutation choices; CUSTOM has no ordinary tier order. */
export const STANDALONE_AUDIENCES = [
  'PUBLIC',
  'FOLLOWERS',
  'FRIENDS',
  'CLOSE_FRIENDS',
  'PRIVATE',
] as const;
export type StandaloneAudience = (typeof STANDALONE_AUDIENCES)[number];
export const standaloneUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export function standaloneAudience(value: unknown): value is StandaloneAudience {
  return typeof value === 'string' && (STANDALONE_AUDIENCES as readonly string[]).includes(value);
}
const kinds = ['TEXT', 'IMAGE', 'GALLERY', 'VIDEO', 'GIF', 'POLL', 'LINK'];
function instantKey(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(value);
  if (!match?.[1]) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === match[1]
    ? `${match[1]}.${(match[2] ?? '').padEnd(9, '0')}`
    : null;
}
export type StandaloneSnapshot = {
  postId: string;
  ownerId: string;
  audience: StandaloneAudience;
  kind: string;
  body: string | null;
  createdAt: string;
  editedAt: string | null;
  mediaIds: string[];
};
/** This is receipt checking, not eligibility inference: older/absent false flags never become true. */
export function standaloneSnapshot(
  raw: unknown,
  postId: string,
  ownerId: string,
): StandaloneSnapshot | null {
  if (
    !standaloneUuid.test(postId) ||
    !standaloneUuid.test(ownerId) ||
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw)
  )
    return null;
  const post = raw as Record<string, unknown>;
  const created = instantKey(post.createdAt),
    edited = instantKey(post.editedAt);
  if (
    post.id !== postId ||
    post.authorId !== ownerId ||
    post.isOwn !== true ||
    post.viewerCanChangeStandaloneAudience !== true ||
    post.state !== 'PUBLISHED' ||
    post.pendingApproval !== false ||
    post.authorPage != null ||
    post.communityId != null ||
    post.originalPost != null ||
    post.archivedAt != null ||
    post.communityRemoval != null ||
    post.scheduledFor != null ||
    typeof post.kind !== 'string' ||
    !kinds.includes(post.kind) ||
    !standaloneAudience(post.audience) ||
    !created ||
    typeof post.createdAt !== 'string' ||
    (post.editedAt != null && (!edited || edited < created)) ||
    (post.body != null && typeof post.body !== 'string') ||
    !Array.isArray(post.media) ||
    post.media.length > 50
  )
    return null;
  const mediaIds: string[] = [],
    seen = new Set<string>();
  for (const raw of post.media as unknown[]) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const id = (raw as Record<string, unknown>).id;
    if (typeof id !== 'string' || !standaloneUuid.test(id) || seen.has(id)) return null;
    seen.add(id);
    mediaIds.push(id);
  }
  return {
    postId,
    ownerId,
    audience: post.audience,
    kind: post.kind,
    body: typeof post.body === 'string' ? post.body : null,
    createdAt: post.createdAt,
    editedAt: typeof post.editedAt === 'string' ? post.editedAt : null,
    mediaIds,
  };
}
/** Server-side digest input for the reviewed content. Never sent as raw post data by the audience action. */
export function standaloneContentKey(snapshot: StandaloneSnapshot): string {
  return JSON.stringify([
    snapshot.postId,
    snapshot.ownerId,
    snapshot.kind,
    snapshot.body,
    snapshot.createdAt,
    snapshot.editedAt,
    snapshot.mediaIds,
  ]);
}
export function standaloneRevision(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}
export function sameStandaloneContent(
  before: StandaloneSnapshot,
  after: StandaloneSnapshot,
): boolean {
  return (
    before.postId === after.postId &&
    before.ownerId === after.ownerId &&
    before.kind === after.kind &&
    before.body === after.body &&
    before.createdAt === after.createdAt &&
    before.editedAt === after.editedAt &&
    before.mediaIds.length === after.mediaIds.length &&
    before.mediaIds.every((id, index) => id === after.mediaIds[index])
  );
}
/** The current native account ceiling can return the selected audience or a narrower one. */
export function allowedEffectiveAudience(
  effective: StandaloneAudience,
  requested: StandaloneAudience,
): boolean {
  return STANDALONE_AUDIENCES.indexOf(effective) >= STANDALONE_AUDIENCES.indexOf(requested);
}
