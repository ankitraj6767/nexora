import { isUuid } from '../post-receipt';

const audiences = ['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS', 'PRIVATE', 'CUSTOM'];
const kinds = ['TEXT', 'IMAGE', 'GALLERY', 'VIDEO', 'GIF', 'LINK'];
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
export type EditLimits = { maxChars: number; windowSeconds: number };
export type PublishedCaption = {
  postId: string;
  authorId: string;
  kind: string;
  body: string;
  audience: string;
  mediaIds: string[];
  createdAt: string;
  editedAt: string | null;
  maxChars: number;
  editable: boolean;
};
export function editLimits(raw: unknown): EditLimits | null {
  const cfg = object(raw);
  if (
    !cfg ||
    typeof cfg.postBodyMaxChars !== 'number' ||
    !Number.isSafeInteger(cfg.postBodyMaxChars) ||
    cfg.postBodyMaxChars < 1 ||
    typeof cfg.postEditWindowSeconds !== 'number' ||
    !Number.isSafeInteger(cfg.postEditWindowSeconds) ||
    cfg.postEditWindowSeconds < 0 ||
    cfg.postEditWindowSeconds > Math.floor(Number.MAX_SAFE_INTEGER / 1000)
  )
    return null;
  return {
    maxChars: Math.min(5000, cfg.postBodyMaxChars),
    windowSeconds: cfg.postEditWindowSeconds,
  };
}
export function potentialPersonalCaption(raw: unknown): boolean {
  const p = object(raw);
  return (
    !!p &&
    p.isOwn === true &&
    p.state === 'PUBLISHED' &&
    p.pendingApproval === false &&
    p.archivedAt == null &&
    p.scheduledFor == null &&
    p.authorPage == null &&
    p.communityId == null &&
    p.communityRemoval == null &&
    p.originalPost == null &&
    p.poll == null &&
    isUuid(p.authorId) &&
    typeof p.kind === 'string' &&
    kinds.includes(p.kind)
  );
}
export function publishedCaption(
  raw: unknown,
  postId: string,
  authorId: string,
  limits: EditLimits,
  now = Date.now(),
): PublishedCaption | null {
  const p = object(raw),
    created = instant(p?.createdAt),
    edited = instant(p?.editedAt);
  if (
    !potentialPersonalCaption(raw) ||
    !p ||
    !isUuid(postId) ||
    !isUuid(authorId) ||
    p.id !== postId ||
    p.authorId !== authorId ||
    typeof p.kind !== 'string' ||
    typeof p.audience !== 'string' ||
    !audiences.includes(p.audience) ||
    (p.body != null && typeof p.body !== 'string') ||
    !created ||
    typeof p.createdAt !== 'string' ||
    (p.editedAt != null && (!edited || edited < created || typeof p.editedAt !== 'string')) ||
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
  const age = now - Date.parse(created);
  return {
    postId,
    authorId,
    kind: p.kind,
    body: typeof p.body === 'string' ? p.body : '',
    audience: p.audience,
    mediaIds,
    createdAt: p.createdAt,
    editedAt: typeof p.editedAt === 'string' ? p.editedAt : null,
    maxChars: limits.maxChars,
    editable: Number.isFinite(age) && age >= 0 && age < limits.windowSeconds * 1000,
  };
}
export function normalizedCaption(raw: unknown, maxChars: number): string | null {
  if (
    typeof raw !== 'string' ||
    raw.length > 5000 ||
    !Number.isSafeInteger(maxChars) ||
    maxChars < 1 ||
    maxChars > 5000
  )
    return null;
  const body = raw.trim().replace(/\n{3,}/g, '\n\n');
  return body && [...body].length <= maxChars ? body : null;
}
export function samePublishedContext(a: PublishedCaption, b: PublishedCaption): boolean {
  return (
    !!a &&
    !!b &&
    a.postId === b.postId &&
    a.authorId === b.authorId &&
    a.kind === b.kind &&
    a.audience === b.audience &&
    a.createdAt === b.createdAt &&
    Array.isArray(a.mediaIds) &&
    Array.isArray(b.mediaIds) &&
    a.mediaIds.length === b.mediaIds.length &&
    a.mediaIds.every((id, i) => id === b.mediaIds[i])
  );
}
export function samePublishedSnapshot(a: PublishedCaption, b: PublishedCaption): boolean {
  return samePublishedContext(a, b) && a.body === b.body && a.editedAt === b.editedAt;
}
export function exactPublishedEdit(
  raw: unknown,
  base: PublishedCaption,
  body: string,
  limits: EditLimits,
): PublishedCaption | null {
  const next = publishedCaption(raw, base.postId, base.authorId, limits);
  if (!next || !samePublishedContext(base, next) || next.body !== body || next.editedAt === null)
    return null;
  const edited = instant(next.editedAt),
    prior = instant(base.editedAt);
  return edited && (!prior || edited >= prior) ? next : null;
}
