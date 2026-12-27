import type { PageView } from './types';
import { isoInstant } from './event-create-receipt';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export function pageCreateId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}
export type PageCreateDraft = { name: string; slug: string; category: string; description: string };
export type PageCreateBody = { name: string; slug: string; category: string; description?: string };
export function canonicalPageCreate(draft: PageCreateDraft): PageCreateBody | null {
  if (
    !draft ||
    [draft.name, draft.slug, draft.category, draft.description].some(
      (value) => typeof value !== 'string',
    )
  )
    return null;
  const slug = draft.slug.trim().toLowerCase(),
    name = draft.name.trim(),
    category = draft.category.trim(),
    description = draft.description.trim();
  if (
    !/^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$/.test(slug) ||
    !name ||
    name.length > 120 ||
    !category ||
    category.length > 48 ||
    description.length > 2000
  )
    return null;
  return { slug, name, category, ...(description ? { description } : {}) };
}
export function exactPageCreateReceipt(
  page: PageView | null | undefined,
  ownerId: string,
  body: PageCreateBody,
): page is PageView {
  return (
    !!page &&
    pageCreateId(page.id) &&
    pageCreateId(ownerId) &&
    page.ownerUserId === ownerId &&
    page.viewerRole === 'ADMIN' &&
    page.state === 'DRAFT' &&
    page.verified === false &&
    page.viewerFollows === false &&
    page.followerCount === 0 &&
    page.canPublish === false &&
    page.slug === body.slug &&
    page.name === body.name &&
    page.category === body.category &&
    (page.description ?? undefined) === body.description &&
    isoInstant(page.createdAt) !== null
  );
}
