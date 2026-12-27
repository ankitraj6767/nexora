import type { PageMemberView, PageView, SearchResults } from './types';
import { pageSettingsId } from './page-settings-receipt';

export const PAGE_ROLES = ['ADMIN', 'EDITOR', 'ANALYST'] as const;
export type AssignablePageRole = (typeof PAGE_ROLES)[number];
export type PageRoleScope = { pageId: string; viewerId: string; ownerId: string };
export type PageRoleTarget =
  | { kind: 'member'; userId: string; role: AssignablePageRole; since: string }
  | { kind: 'search'; userId: string; handle: string; query: string };
export const isAssignablePageRole = (value: unknown): value is AssignablePageRole =>
  typeof value === 'string' && (PAGE_ROLES as readonly string[]).includes(value);
const instant = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value) &&
  Number.isFinite(Date.parse(value));
export function pageRoleScope(
  page: PageView | undefined,
  pageId: string,
  actor: unknown,
): PageRoleScope | null {
  return pageSettingsId(pageId) &&
    page?.id === pageId &&
    pageSettingsId(actor) &&
    pageSettingsId(page.ownerUserId) &&
    page.viewerRole === 'ADMIN'
    ? { pageId, viewerId: actor, ownerId: page.ownerUserId }
    : null;
}
export function validPageRoleScope(scope: PageRoleScope): boolean {
  return (
    !!scope &&
    pageSettingsId(scope.pageId) &&
    pageSettingsId(scope.viewerId) &&
    pageSettingsId(scope.ownerId)
  );
}
export function visiblePageRoster(rows: unknown, scope: PageRoleScope): PageMemberView[] | null {
  if (!validPageRoleScope(scope) || !Array.isArray(rows) || rows.length > 50) return null;
  const ids = new Set<string>();
  for (const value of rows as unknown[]) {
    if (!value || typeof value !== 'object') return null;
    const row = value as Record<string, unknown>;
    if (
      !pageSettingsId(row.userId) ||
      ids.has(row.userId) ||
      !isAssignablePageRole(row.role) ||
      !instant(row.since) ||
      (row.handle != null && typeof row.handle !== 'string') ||
      (row.displayName != null && typeof row.displayName !== 'string') ||
      (row.userId === scope.ownerId && row.role !== 'ADMIN')
    )
      return null;
    ids.add(row.userId);
  }
  // An unavailable/filtered roster never proves that another person lacks a role. Require the
  // current actor's actual visible ADMIN row before exposing any management controls.
  const roster = rows as PageMemberView[];
  return roster.some((row) => row.userId === scope.viewerId && row.role === 'ADMIN')
    ? roster
    : null;
}
export function validPageRoleTarget(scope: PageRoleScope, target: PageRoleTarget): boolean {
  return (
    validPageRoleScope(scope) &&
    !!target &&
    pageSettingsId(target.userId) &&
    target.userId !== scope.viewerId &&
    target.userId !== scope.ownerId &&
    (target.kind === 'member'
      ? isAssignablePageRole(target.role) && instant(target.since)
      : target.kind === 'search' &&
        typeof target.handle === 'string' &&
        target.handle.length > 0 &&
        target.handle.length <= 64 &&
        typeof target.query === 'string' &&
        target.query.trim() === target.query &&
        target.query.length > 0 &&
        target.query.length <= 200)
  );
}
export function exactMemberTarget(
  roster: PageMemberView[],
  scope: PageRoleScope,
  target: PageRoleTarget,
): boolean {
  return (
    validPageRoleTarget(scope, target) &&
    target.kind === 'member' &&
    roster.some(
      (row) =>
        row.userId === target.userId && row.role === target.role && row.since === target.since,
    )
  );
}
export function currentRoleSearch(
  results: SearchResults | undefined,
  scope: PageRoleScope,
  roster: PageMemberView[],
): { userId: string; handle: string; name: string }[] | null {
  if (!results || !Array.isArray(results.results) || results.results.length > 15) return null;
  const visible = new Set(roster.map((row) => row.userId)),
    seen = new Set<string>();
  const candidates: { userId: string; handle: string; name: string }[] = [];
  for (const hit of results.results) {
    if (
      hit?.type !== 'USER' ||
      !pageSettingsId(hit.id) ||
      seen.has(hit.id) ||
      typeof hit.handle !== 'string' ||
      !hit.handle ||
      hit.handle.length > 64 ||
      (hit.title != null && typeof hit.title !== 'string')
    )
      return null;
    seen.add(hit.id);
    if (hit.id !== scope.viewerId && hit.id !== scope.ownerId && !visible.has(hit.id))
      candidates.push({ userId: hit.id, handle: hit.handle, name: hit.title ?? `@${hit.handle}` });
  }
  return candidates;
}
export function exactRoleReceipt(
  rows: unknown,
  scope: PageRoleScope,
  target: PageRoleTarget,
  desired: AssignablePageRole,
): boolean {
  const roster = visiblePageRoster(rows, scope);
  return (
    !!roster &&
    validPageRoleTarget(scope, target) &&
    isAssignablePageRole(desired) &&
    roster.some(
      (row) =>
        row.userId === target.userId &&
        row.role === desired &&
        (target.kind !== 'member' || row.since === target.since),
    )
  );
}

export type PageOwnerTarget = Extract<PageRoleTarget, { kind: 'member' }> & {
  role: 'ADMIN';
  handle: string;
};
/** Local ADMIN is a selected role, never proof of global ownership eligibility. Native checks it. */
export function validOwnershipTransfer(
  scope: PageRoleScope,
  target: PageOwnerTarget,
  typedHandle: unknown,
): boolean {
  return (
    validPageRoleTarget(scope, target) &&
    scope.viewerId === scope.ownerId &&
    target.role === 'ADMIN' &&
    typeof target.handle === 'string' &&
    target.handle.length > 0 &&
    target.handle.length <= 64 &&
    typeof typedHandle === 'string' &&
    typedHandle === `@${target.handle}`
  );
}
export function exactOwnershipTarget(
  roster: PageMemberView[],
  scope: PageRoleScope,
  target: PageOwnerTarget,
  typedHandle: string,
): boolean {
  return (
    validOwnershipTransfer(scope, target, typedHandle) &&
    exactMemberTarget(roster, scope, target) &&
    roster.some((row) => row.userId === target.userId && row.handle === target.handle)
  );
}
export function exactPageOwnerReceipt(
  receipt: PageView | undefined,
  scope: PageRoleScope,
  target: PageOwnerTarget,
  slug: string,
): boolean {
  return (
    pageSettingsId(scope.pageId) &&
    receipt?.id === scope.pageId &&
    receipt.ownerUserId === target.userId &&
    receipt.viewerRole === 'ADMIN' &&
    typeof slug === 'string' &&
    slug.length > 0 &&
    receipt.slug === slug
  );
}
