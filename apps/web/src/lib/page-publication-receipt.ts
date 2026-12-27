import type { PageState, PageView } from './types';
import { pageSettingsId } from './page-settings-receipt';
export type PublicationScope = {
  pageId: string;
  viewerId: string;
  ownerId: string;
  slug: string;
  state: PageState;
};
export type PublicationTarget = 'PUBLISHED' | 'UNPUBLISHED';
const state = (value: unknown): value is PageState =>
  value === 'DRAFT' || value === 'PUBLISHED' || value === 'UNPUBLISHED';
export function publicationScope(
  page: PageView | undefined,
  pageId: string,
  actor: unknown,
): PublicationScope | null {
  return pageSettingsId(pageId) &&
    page?.id === pageId &&
    pageSettingsId(actor) &&
    pageSettingsId(page.ownerUserId) &&
    typeof page.slug === 'string' &&
    page.slug.length > 0 &&
    page.viewerRole === 'ADMIN' &&
    state(page.state) &&
    page.canPublish === (page.state === 'PUBLISHED')
    ? { pageId, viewerId: actor, ownerId: page.ownerUserId, slug: page.slug, state: page.state }
    : null;
}
export function validPublicationScope(scope: PublicationScope): boolean {
  return (
    !!scope &&
    pageSettingsId(scope.pageId) &&
    pageSettingsId(scope.viewerId) &&
    pageSettingsId(scope.ownerId) &&
    typeof scope.slug === 'string' &&
    scope.slug.length > 0 &&
    state(scope.state)
  );
}
export function allowedPublicationTarget(
  scope: PublicationScope,
  desired: unknown,
): desired is PublicationTarget {
  return (
    validPublicationScope(scope) &&
    (scope.state === 'PUBLISHED' ? desired === 'UNPUBLISHED' : desired === 'PUBLISHED')
  );
}
export function samePublicationScope(
  left: PublicationScope | null,
  right: PublicationScope,
): boolean {
  return (
    !!left &&
    left.pageId === right.pageId &&
    left.viewerId === right.viewerId &&
    left.ownerId === right.ownerId &&
    left.slug === right.slug &&
    left.state === right.state
  );
}
export function exactPublicationReceipt(
  receipt: PageView | undefined,
  scope: PublicationScope,
  desired: PublicationTarget,
): boolean {
  if (!allowedPublicationTarget(scope, desired)) return false;
  return samePublicationScope(publicationScope(receipt, scope.pageId, scope.viewerId), {
    ...scope,
    state: desired,
  });
}

/** Explicit exact typed current slug, never a guessed page or a clamped confirmation. */
export function validPageDeletion(scope: PublicationScope, typedSlug: unknown): boolean {
  return validPublicationScope(scope) && typeof typedSlug === 'string' && typedSlug === scope.slug;
}
