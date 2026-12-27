import type { PageView, ProfileView } from './types';
import { api, ApiError } from './api';
import { canonicalInboxCursor } from './inbox-navigation';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export function validPageActor(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}
export const MANAGED_PAGE_LIMIT = 50;
type Role = 'ADMIN' | 'EDITOR' | 'ANALYST';
type State = 'DRAFT' | 'PUBLISHED' | 'UNPUBLISHED';
export type ManagedPageRow = {
  id: string;
  name: string;
  slug: string;
  category: string;
  role: Role;
  state: State;
};
export type FollowedPageRow = { id: string; name: string; category: string };
type DirectoryPage<T> = { items: T[]; nextCursor: string | null };
export type OwnPageResult<T> =
  | { kind: 'ready'; items: T[]; nextCursor: string | null; older: boolean }
  | { kind: 'denied' | 'invalid' }
  | { kind: 'unavailable'; retry: boolean };
export type ManagedPagesResult = OwnPageResult<ManagedPageRow>;
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
function isRole(value: unknown): value is Role {
  return value === 'ADMIN' || value === 'EDITOR' || value === 'ANALYST';
}
function isState(value: unknown): value is State {
  return value === 'DRAFT' || value === 'PUBLISHED' || value === 'UNPUBLISHED';
}
function exactEnvelope(
  value: unknown,
  requested?: string,
): { items: unknown[]; nextCursor: string | null } | null {
  if (
    !record(value) ||
    !Array.isArray(value.items) ||
    value.items.length > MANAGED_PAGE_LIMIT ||
    value.totalCount !== null
  )
    return null;
  if (value.nextCursor === null) return { items: value.items as unknown[], nextCursor: null };
  const nextCursor = canonicalInboxCursor(value.nextCursor);
  if (!nextCursor || nextCursor === requested) return null;
  return { items: value.items as unknown[], nextCursor };
}
function validBase(
  row: unknown,
): row is Pick<PageView, 'id' | 'name' | 'category' | 'state'> & Record<string, unknown> {
  return (
    record(row) &&
    validPageActor(row.id) &&
    typeof row.name === 'string' &&
    !!row.name.trim() &&
    typeof row.category === 'string' &&
    !!row.category.trim() &&
    isState(row.state)
  );
}
/** Native role-grant order is authoritative; page creation time is not an order key. */
export function exactManagedPages(
  value: unknown,
  requested?: string,
): DirectoryPage<ManagedPageRow> | null {
  const page = exactEnvelope(value, requested);
  if (!page) return null;
  const ids = new Set<string>(),
    items: ManagedPageRow[] = [];
  for (const row of page.items) {
    if (
      !validBase(row) ||
      ids.has(row.id.toLowerCase()) ||
      !isRole(row.viewerRole) ||
      typeof row.slug !== 'string' ||
      !/^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$/.test(row.slug)
    )
      return null;
    ids.add(row.id.toLowerCase());
    items.push({
      id: row.id,
      name: row.name,
      slug: row.slug,
      category: row.category,
      role: row.viewerRole,
      state: row.state,
    });
  }
  return { items, nextCursor: page.nextCursor };
}
/** The directory still displays only published follows; role-authorized unpublished pages may
 * appear in the native page but never become public directory cards. Keep its opaque continuation. */
export function exactFollowedPages(
  value: unknown,
  requested?: string,
): DirectoryPage<FollowedPageRow> | null {
  const page = exactEnvelope(value, requested);
  if (!page) return null;
  const ids = new Set<string>(),
    items: FollowedPageRow[] = [];
  for (const row of page.items) {
    if (
      !validBase(row) ||
      ids.has(row.id.toLowerCase()) ||
      row.viewerFollows !== true ||
      (row.viewerRole != null && !isRole(row.viewerRole)) ||
      (row.state !== 'PUBLISHED' && !isRole(row.viewerRole))
    )
      return null;
    ids.add(row.id.toLowerCase());
    if (row.state === 'PUBLISHED')
      items.push({ id: row.id, name: row.name, category: row.category });
  }
  return { items, nextCursor: page.nextCursor };
}
const read = { expectedStatus: 200, rejectRedirect: true, noRetry: true } as const;
async function readDirectory<T>(
  viewerId: string | undefined,
  rawCursor: unknown,
  fetchPage: (cursor?: string) => Promise<unknown>,
  parse: (value: unknown, cursor?: string) => DirectoryPage<T> | null,
): Promise<OwnPageResult<T>> {
  if (!validPageActor(viewerId)) return { kind: 'denied' };
  const cursor = canonicalInboxCursor(rawCursor);
  if (rawCursor !== undefined && !cursor) return { kind: 'invalid' };
  try {
    const viewer = await api<ProfileView>('/api/v1/users/me', read);
    if (viewer?.userId !== viewerId) return { kind: 'denied' };
    const value = parse(await fetchPage(cursor), cursor);
    return value
      ? {
          kind: 'ready',
          items: value.items,
          nextCursor: value.nextCursor,
          older: cursor !== undefined,
        }
      : { kind: 'unavailable', retry: true };
  } catch (error) {
    if (error instanceof ApiError) {
      if ([401, 403].includes(error.status)) return { kind: 'denied' };
      if (error.status === 400 && error.code === 'INVALID_CURSOR') return { kind: 'invalid' };
      return { kind: 'unavailable', retry: error.status === 503 || error.status === 504 };
    }
    return { kind: 'unavailable', retry: true };
  }
}
function query(cursor?: string) {
  return `limit=50${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`;
}
export async function readManagedPages(
  viewerId: string | undefined,
  rawCursor?: unknown,
): Promise<ManagedPagesResult> {
  return readDirectory(
    viewerId,
    rawCursor,
    (cursor) => api<unknown>(`/api/v1/pages/mine?${query(cursor)}`, read),
    exactManagedPages,
  );
}
export async function readFollowedPages(
  viewerId: string | undefined,
  rawCursor?: unknown,
): Promise<OwnPageResult<FollowedPageRow>> {
  return readDirectory(
    viewerId,
    rawCursor,
    (cursor) => api<unknown>(`/api/v1/pages/following?${query(cursor)}`, read),
    exactFollowedPages,
  );
}
