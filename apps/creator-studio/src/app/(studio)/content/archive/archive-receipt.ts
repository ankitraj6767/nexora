import { isUuid } from '../post-receipt';

export type ArchiveSnapshot = {
  postId: string;
  authorId: string;
  body: string;
  audience: string;
  kind: string;
  createdAt: string;
  archivedAt: string | null;
  mediaIds: string[];
};
export type ArchiveVerb = 'archive' | 'restore';
export type ArchiveRow = {
  id: string;
  body: string;
  archivedAt: string;
  restoreTarget?: ArchiveSnapshot;
};
const audiences = ['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS', 'PRIVATE', 'CUSTOM'];
const kinds = [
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
const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
const instant = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(raw);
  if (!m || !Number.isFinite(Date.parse(raw)) || new Date(raw).toISOString().slice(0, 19) !== m[1])
    return null;
  return m[1] + '.' + (m[2] ?? '').padEnd(9, '0') + 'Z';
};
export function archiveSnapshot(
  raw: unknown,
  owner: string,
  postId?: string,
): ArchiveSnapshot | null {
  const p = object(raw),
    created = instant(p?.createdAt),
    archived = instant(p?.archivedAt);
  if (
    !p ||
    !isUuid(owner) ||
    !isUuid(p.id) ||
    (postId !== undefined && p.id !== postId) ||
    p.isOwn !== true ||
    p.authorId !== owner ||
    p.authorPage != null ||
    p.communityId != null ||
    p.communityRemoval != null ||
    p.state !== 'PUBLISHED' ||
    p.pendingApproval !== false ||
    p.scheduledFor != null ||
    !created ||
    typeof p.createdAt !== 'string' ||
    (p.archivedAt != null &&
      (!archived || archived < created || typeof p.archivedAt !== 'string')) ||
    typeof p.audience !== 'string' ||
    !audiences.includes(p.audience) ||
    typeof p.kind !== 'string' ||
    !kinds.includes(p.kind) ||
    (p.body != null && typeof p.body !== 'string') ||
    !Array.isArray(p.media) ||
    p.media.length > 50
  )
    return null;
  const mediaIds: string[] = [],
    seen = new Set<string>();
  for (const value of p.media as unknown[]) {
    const id = object(value)?.id;
    if (!isUuid(id) || seen.has(id.toLowerCase())) return null;
    seen.add(id.toLowerCase());
    mediaIds.push(id);
  }
  return {
    postId: p.id,
    authorId: owner,
    body: typeof p.body === 'string' ? p.body : '',
    audience: p.audience,
    kind: p.kind,
    createdAt: p.createdAt,
    archivedAt: typeof p.archivedAt === 'string' ? p.archivedAt : null,
    mediaIds,
  };
}
export function sameArchiveContext(a: ArchiveSnapshot, b: ArchiveSnapshot): boolean {
  return (
    !!a &&
    !!b &&
    a.postId === b.postId &&
    a.authorId === b.authorId &&
    a.body === b.body &&
    a.audience === b.audience &&
    a.kind === b.kind &&
    a.createdAt === b.createdAt &&
    Array.isArray(a.mediaIds) &&
    Array.isArray(b.mediaIds) &&
    a.mediaIds.length === b.mediaIds.length &&
    a.mediaIds.every((id, i) => id === b.mediaIds[i])
  );
}
export function sameArchiveSnapshot(a: ArchiveSnapshot, b: ArchiveSnapshot): boolean {
  return sameArchiveContext(a, b) && a.archivedAt === b.archivedAt;
}
export function expectedArchiveState(snapshot: ArchiveSnapshot, verb: ArchiveVerb): boolean {
  return verb === 'archive' ? instant(snapshot.archivedAt) !== null : snapshot.archivedAt === null;
}
export function validArchiveCursor(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= 4096 &&
    raw.trim() === raw &&
    ![...raw].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  );
}
export function checkedArchivePage(
  raw: unknown,
  owner: string,
  cursor?: string,
): { items: ArchiveRow[]; nextCursor: string | null } | null {
  const page = object(raw);
  if (
    !isUuid(owner) ||
    (cursor !== undefined && !validArchiveCursor(cursor)) ||
    !page ||
    page.totalCount != null ||
    !Array.isArray(page.items) ||
    page.items.length > 20 ||
    (page.nextCursor != null &&
      (!validArchiveCursor(page.nextCursor) || page.nextCursor === cursor))
  )
    return null;
  const items: ArchiveRow[] = [],
    seen = new Set<string>();
  let prior: string | null = null;
  for (const value of page.items as unknown[]) {
    const p = object(value),
      at = instant(p?.archivedAt),
      created = instant(p?.createdAt);
    if (
      !p ||
      !isUuid(p.id) ||
      seen.has(p.id.toLowerCase()) ||
      p.isOwn !== true ||
      p.state !== 'PUBLISHED' ||
      p.pendingApproval !== false ||
      !at ||
      !created ||
      at < created ||
      typeof p.archivedAt !== 'string' ||
      (p.body != null && typeof p.body !== 'string') ||
      (p.authorId != null && p.authorId !== owner) ||
      (p.authorPage != null && (p.authorId != null || !isUuid(object(p.authorPage)?.pageId)))
    )
      return null;
    const key = at + p.id.toLowerCase();
    if (prior !== null && key >= prior) return null;
    prior = key;
    seen.add(p.id.toLowerCase());
    const restoreTarget = archiveSnapshot(p, owner, p.id);
    items.push({
      id: p.id,
      body: typeof p.body === 'string' ? p.body : '',
      archivedAt: p.archivedAt,
      ...(restoreTarget ? { restoreTarget } : {}),
    });
  }
  return { items, nextCursor: typeof page.nextCursor === 'string' ? page.nextCursor : null };
}
