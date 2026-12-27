import type { Page, PageView, ProfileView } from './types';
import { api, ApiError } from './api';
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
export type ManagedPagesResult =
  | { kind: 'ready'; items: ManagedPageRow[] }
  | { kind: 'denied' | 'unavailable' };
function isRole(value: unknown): value is Role {
  return value === 'ADMIN' || value === 'EDITOR' || value === 'ANALYST';
}
function isState(value: unknown): value is State {
  return value === 'DRAFT' || value === 'PUBLISHED' || value === 'UNPUBLISHED';
}
/** Native mine uses a bounded role lookup, not a complete history, even if fewer than 50 rows survive. */
export function exactManagedPages(value: unknown): ManagedPageRow[] | null {
  const page = value as Page<PageView> | null;
  if (
    !Array.isArray(page?.items) ||
    page.items.length > MANAGED_PAGE_LIMIT ||
    page.nextCursor !== null ||
    page.totalCount !== null
  )
    return null;
  const ids = new Set<string>(),
    items: ManagedPageRow[] = [];
  for (const row of page.items) {
    if (
      !row ||
      !validPageActor(row.id) ||
      ids.has(row.id) ||
      !isRole(row.viewerRole) ||
      !isState(row.state) ||
      typeof row.name !== 'string' ||
      !row.name.trim() ||
      typeof row.slug !== 'string' ||
      !/^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$/.test(row.slug) ||
      typeof row.category !== 'string' ||
      !row.category.trim()
    )
      return null;
    ids.add(row.id);
    items.push({
      id: row.id,
      name: row.name,
      slug: row.slug,
      category: row.category,
      role: row.viewerRole,
      state: row.state,
    });
  }
  return items;
}
const read = { expectedStatus: 200, rejectRedirect: true, noRetry: true } as const;
export async function readManagedPages(viewerId: string | undefined): Promise<ManagedPagesResult> {
  if (!validPageActor(viewerId)) return { kind: 'denied' };
  try {
    const viewer = await api<ProfileView>('/api/v1/users/me', read);
    if (viewer?.userId !== viewerId) return { kind: 'denied' };
    const page = await api<Page<PageView>>('/api/v1/pages/mine?limit=50', read);
    const items = exactManagedPages(page);
    return items ? { kind: 'ready', items } : { kind: 'unavailable' };
  } catch (error) {
    return error instanceof ApiError && [401, 403].includes(error.status)
      ? { kind: 'denied' }
      : { kind: 'unavailable' };
  }
}
