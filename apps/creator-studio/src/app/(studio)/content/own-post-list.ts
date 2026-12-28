import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { readPostMediaSummary } from '@/lib/post-media-summary';
import { readPostPrivacyLabel } from './post-privacy-read';
import { readPlaceLabel } from './place-read';
import { readPollSummary, type PollRead } from './poll-read';
import type { Audience } from '@/lib/types';
import { archiveSnapshot, type ArchiveSnapshot } from './archive/archive-receipt';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AUDIENCES: readonly Audience[] = [
  'PUBLIC',
  'FOLLOWERS',
  'FRIENDS',
  'CLOSE_FRIENDS',
  'PRIVATE',
  'CUSTOM',
];
export interface OwnContentRow {
  id: string;
  authorPage?: { pageId: string; name: string };
  pageUnavailable: boolean;
  canDelete: boolean;
  archiveTarget?: ArchiveSnapshot;
  createdAt: string;
  audience: Audience;
  edited: boolean;
  body: string;
  poll?: PollRead;
  placeLabel?: string;
  privacyLabel: string;
  mediaLabel: string;
  reactionCount: number;
  commentCount: number;
  shareCount: number;
}
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function uuid(raw: unknown): raw is string {
  return typeof raw === 'string' && UUID.test(raw);
}
function count(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0;
}
function instant(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(raw) &&
    Number.isFinite(Date.parse(raw))
  );
}
export function checkedOwnContent(
  raw: unknown,
  owner: unknown,
  pending: boolean,
): OwnContentRow[] | null {
  if (!uuid(owner) || !Array.isArray(raw) || raw.length > (pending ? 25 : 30)) return null;
  const rows: OwnContentRow[] = [];
  const seen = new Set<string>();
  for (const value of raw as unknown[]) {
    const p = object(value);
    if (
      !p ||
      !uuid(p.id) ||
      seen.has(p.id.toLowerCase()) ||
      p.isOwn !== true ||
      p.state !== (pending ? 'PENDING_APPROVAL' : 'PUBLISHED') ||
      p.pendingApproval !== pending ||
      p.archivedAt != null ||
      (p.body != null && typeof p.body !== 'string') ||
      typeof p.audience !== 'string' ||
      !AUDIENCES.includes(p.audience as Audience) ||
      !instant(p.createdAt) ||
      (p.editedAt != null && !instant(p.editedAt)) ||
      !count(p.reactionCount) ||
      !count(p.commentCount) ||
      !count(p.shareCount)
    )
      return null;
    // Page operators are intentionally withheld even from themselves, including when the page is missing.
    // Any supplied personal identity must match the current actor; never synthesize one for a withheld page.
    let authorPage: OwnContentRow['authorPage'];
    if (p.authorPage != null) {
      const page = object(p.authorPage);
      if (
        pending ||
        p.authorId != null ||
        !uuid(page?.pageId) ||
        typeof page.name !== 'string' ||
        !page.name.trim()
      )
        return null;
      authorPage = { pageId: page.pageId, name: page.name };
    } else if (p.authorId != null && p.authorId !== owner) return null;
    if (pending && (!uuid(p.communityId) || p.authorId !== owner)) return null;
    const pageUnavailable = p.authorId == null && !authorPage;
    const archiveTarget = !pending ? archiveSnapshot(p, owner, p.id) : null;
    const poll = readPollSummary(p);
    const placeLabel = readPlaceLabel(p.location);
    seen.add(p.id.toLowerCase());
    rows.push({
      id: p.id,
      authorPage,
      pageUnavailable,
      canDelete: !pending && !pageUnavailable,
      ...(archiveTarget ? { archiveTarget } : {}),
      createdAt: p.createdAt,
      audience: p.audience as Audience,
      edited: p.editedAt != null,
      body: typeof p.body === 'string' ? p.body : '',
      ...(poll ? { poll } : {}),
      ...(placeLabel ? { placeLabel } : {}),
      privacyLabel: readPostPrivacyLabel(p),
      mediaLabel: readPostMediaSummary(p.media),
      reactionCount: p.reactionCount,
      commentCount: p.commentCount,
      shareCount: p.shareCount,
    });
  }
  return rows;
}
export type OwnContentRead =
  | { status: 'ready'; rows: OwnContentRow[] }
  | { status: 'denied' | 'unavailable' };
export async function readOwnContent(owner: unknown, pending: boolean): Promise<OwnContentRead> {
  if (!uuid(owner)) return { status: 'unavailable' };
  try {
    const rows = checkedOwnContent(
      await api<unknown>(
        pending ? '/api/v1/posts/mine/pending?limit=25' : '/api/v1/posts/mine?limit=30',
        { expectedStatus: 200, cache: 'no-store' },
      ),
      owner,
      pending,
    );
    return rows ? { status: 'ready', rows } : { status: 'unavailable' };
  } catch (error) {
    if (error instanceof ApiError && error.isUnauthenticated) await redirectUnauthenticated();
    if (error instanceof ApiError && error.isForbidden) return { status: 'denied' };
    return { status: 'unavailable' };
  }
}
