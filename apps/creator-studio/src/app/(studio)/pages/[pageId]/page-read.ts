import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { isUuid, ownAuthorId } from '../../content/post-receipt';
import { instantKey } from '../../content/scheduled/scheduled-receipt';
import { managedPage, type ManagedPage } from '../page-receipt';
import type { PageState } from '@/lib/types';

type Role = 'ADMIN' | 'EDITOR' | 'ANALYST';
function role(raw: unknown): raw is Role {
  return raw === 'ADMIN' || raw === 'EDITOR' || raw === 'ANALYST';
}
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function instant(raw: unknown): raw is string {
  return typeof raw === 'string' && instantKey(raw) !== null;
}
interface PageDetails {
  id: string;
  name: string;
  slug: string;
  state: PageState;
  verified: boolean;
  followerCount: number;
  viewerRole: Role | null;
  editable: ManagedPage | null;
}
export function checkedPageDetails(
  raw: unknown,
  pageId: string,
  actor: string,
): PageDetails | null {
  const page = object(raw);
  if (
    !page ||
    !isUuid(actor) ||
    !isUuid(pageId) ||
    !isUuid(page.id) ||
    page.id.toLowerCase() !== pageId.toLowerCase() ||
    !isUuid(page.ownerUserId) ||
    typeof page.name !== 'string' ||
    !page.name.trim() ||
    typeof page.category !== 'string' ||
    !page.category.trim() ||
    typeof page.slug !== 'string' ||
    !/^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$/.test(page.slug) ||
    (page.state !== 'DRAFT' && page.state !== 'PUBLISHED' && page.state !== 'UNPUBLISHED') ||
    typeof page.verified !== 'boolean' ||
    typeof page.followerCount !== 'number' ||
    !Number.isSafeInteger(page.followerCount) ||
    page.followerCount < 0 ||
    !instant(page.createdAt) ||
    (page.viewerRole != null && !role(page.viewerRole)) ||
    typeof page.canPublish !== 'boolean' ||
    typeof page.viewerFollows !== 'boolean' ||
    (page.ownerUserId.toLowerCase() === actor.toLowerCase() && page.viewerRole !== 'ADMIN') ||
    (page.viewerRole == null && page.state !== 'PUBLISHED') ||
    (page.canPublish &&
      (page.state !== 'PUBLISHED' || !['ADMIN', 'EDITOR'].includes(String(page.viewerRole))))
  )
    return null;
  const editable = page.viewerRole === 'ADMIN' ? managedPage(page) : null;
  if (page.viewerRole === 'ADMIN' && !editable) return null;
  return {
    id: page.id,
    name: page.name,
    slug: page.slug,
    state: page.state,
    verified: page.verified,
    followerCount: page.followerCount,
    viewerRole: role(page.viewerRole) ? page.viewerRole : null,
    editable,
  };
}
export interface RosterRow {
  userId: string;
  handle?: string;
  displayName?: string;
  role: Role;
  since: string;
}
export function checkedRoster(raw: unknown, actor: string, currentRole: Role): RosterRow[] | null {
  if (!Array.isArray(raw) || raw.length > 50 || !isUuid(actor)) return null;
  const rows: RosterRow[] = [];
  const seen = new Set<string>();
  for (const value of raw as unknown[]) {
    const row = object(value);
    if (
      !row ||
      !isUuid(row.userId) ||
      seen.has(row.userId.toLowerCase()) ||
      !role(row.role) ||
      (row.handle != null && typeof row.handle !== 'string') ||
      (row.displayName != null && typeof row.displayName !== 'string') ||
      !instant(row.since) ||
      (row.userId.toLowerCase() === actor.toLowerCase() && row.role !== currentRole)
    )
      return null;
    seen.add(row.userId.toLowerCase());
    rows.push({
      userId: row.userId,
      role: row.role,
      since: row.since,
      ...(typeof row.handle === 'string' ? { handle: row.handle } : {}),
      ...(typeof row.displayName === 'string' ? { displayName: row.displayName } : {}),
    });
  }
  return rows;
}
export interface VerificationRow {
  id: string;
  state: 'PENDING' | 'APPROVED' | 'REJECTED';
  createdAt: string;
}
export function checkedVerification(raw: unknown, pageId: string): VerificationRow[] | null {
  if (!isUuid(pageId) || !Array.isArray(raw) || raw.length > 20) return null;
  const rows: VerificationRow[] = [];
  const seen = new Set<string>();
  let pending = false;
  for (const value of raw as unknown[]) {
    const row = object(value);
    const created = instantKey(row?.createdAt),
      decided = instantKey(row?.decidedAt);
    if (
      !row ||
      !isUuid(row.id) ||
      seen.has(row.id.toLowerCase()) ||
      !isUuid(row.pageId) ||
      row.pageId.toLowerCase() !== pageId.toLowerCase() ||
      !isUuid(row.requestedBy) ||
      (row.state !== 'PENDING' && row.state !== 'APPROVED' && row.state !== 'REJECTED') ||
      !instant(row.createdAt) ||
      created === null ||
      (row.state === 'PENDING'
        ? pending || row.decidedAt != null
        : decided === null || decided < created)
    )
      return null;
    seen.add(row.id.toLowerCase());
    pending ||= row.state === 'PENDING';
    rows.push({ id: row.id, state: row.state, createdAt: row.createdAt });
  }
  return rows;
}
type Read<T> = { status: 'ready'; value: T } | { status: 'denied' | 'unavailable' };
export type ManagedPageRead =
  | {
      status: 'ready';
      page: PageDetails;
      roster: Read<RosterRow[]>;
      verification: Read<VerificationRow[]> | null;
    }
  | { status: 'missing' | 'denied' | 'unavailable' };
const read = { expectedStatus: 200, cache: 'no-store' as const };
async function section<T>(path: string, check: (raw: unknown) => T | null): Promise<Read<T>> {
  try {
    const value = check(await api<unknown>(path, read));
    return value !== null ? { status: 'ready', value } : { status: 'unavailable' };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'denied' };
    }
    return { status: 'unavailable' };
  }
}
export async function readManagedPage(pageId: unknown): Promise<ManagedPageRead> {
  if (!isUuid(pageId)) return { status: 'missing' };
  let actor: string;
  let page: PageDetails;
  const path = `/api/v1/pages/${encodeURIComponent(pageId)}`;
  try {
    const currentActor = ownAuthorId(await api<unknown>('/api/v1/users/me', read));
    if (!currentActor) return { status: 'unavailable' };
    actor = currentActor;
    const currentPage = checkedPageDetails(await api<unknown>(path, read), pageId, actor);
    if (!currentPage) return { status: 'unavailable' };
    page = currentPage;
    if (!page.viewerRole) return { status: 'denied' };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.status === 404) return { status: 'missing' };
      if (error.isForbidden) return { status: 'denied' };
    }
    return { status: 'unavailable' };
  }
  const currentRole = page.viewerRole;
  const [roster, verification] = await Promise.all([
    section(path + '/roles', (raw) => checkedRoster(raw, actor, currentRole)),
    currentRole === 'ADMIN'
      ? section(path + '/verification', (raw) => checkedVerification(raw, pageId))
      : Promise.resolve(null),
  ]);
  return { status: 'ready', page, roster, verification };
}
