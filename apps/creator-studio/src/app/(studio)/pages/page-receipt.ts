import { isUuid } from '../content/post-receipt';
import type { PageState } from '@/lib/types';
export const PAGE_FIELDS = [
  'name',
  'category',
  'description',
  'contactEmail',
  'contactPhone',
  'websiteUrl',
] as const;
export type PageField = (typeof PAGE_FIELDS)[number];
export type PageFields = Record<PageField, string>;
export type ManagedPage = {
  id: string;
  ownerId: string;
  slug: string;
  role: 'OWNER' | 'ADMIN';
  state: PageState;
  values: PageFields;
};
export type CreateInput = { slug: string; name: string; category: string; description: string };
export function managedPage(raw: unknown): ManagedPage | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (
    !isUuid(value.id) ||
    !isUuid(value.ownerUserId) ||
    typeof value.slug !== 'string' ||
    !value.slug ||
    (value.viewerRole !== 'OWNER' && value.viewerRole !== 'ADMIN') ||
    (value.state !== 'DRAFT' && value.state !== 'PUBLISHED' && value.state !== 'UNPUBLISHED')
  )
    return null;
  const values = {} as PageFields;
  for (const field of PAGE_FIELDS) {
    const item = value[field];
    if (item != null && typeof item !== 'string') return null;
    values[field] = typeof item === 'string' ? item : '';
  }
  if (!values.name || !values.category) return null;
  return {
    id: value.id,
    ownerId: value.ownerUserId,
    slug: value.slug,
    role: value.viewerRole,
    state: value.state,
    values,
  };
}
export function createdPage(raw: unknown, ownerId: string, input: CreateInput): ManagedPage | null {
  const page = managedPage(raw);
  return page?.ownerId === ownerId &&
    page.state === 'DRAFT' &&
    page.slug === input.slug &&
    page.values.name === input.name &&
    page.values.category === input.category &&
    page.values.description === input.description
    ? page
    : null;
}
export function samePage(a: ManagedPage, b: ManagedPage): boolean {
  return a.id === b.id && a.ownerId === b.ownerId && a.slug === b.slug && a.role === b.role;
}
export function pageChanges(base: ManagedPage, draft: PageFields): Partial<PageFields> {
  const changes: Partial<PageFields> = {};
  for (const field of PAGE_FIELDS) {
    const value = draft[field].trim();
    if (value !== base.values[field]) changes[field] = value;
  }
  return changes;
}
export function matchesPageEdit(
  base: ManagedPage,
  changes: Partial<PageFields>,
  actual: ManagedPage,
): boolean {
  return (
    samePage(base, actual) &&
    base.state === actual.state &&
    PAGE_FIELDS.every(
      (field) => changes[field] === undefined || actual.values[field] === changes[field],
    )
  );
}
export function validBase(raw: unknown): raw is ManagedPage {
  if (!raw || typeof raw !== 'object') return false;
  const base = raw as Record<string, unknown>;
  if (!base.values || typeof base.values !== 'object') return false;
  const values = base.values as Record<string, unknown>;
  return (
    PAGE_FIELDS.every((field) => typeof values[field] === 'string') &&
    managedPage({
      ...values,
      id: base.id,
      ownerUserId: base.ownerId,
      slug: base.slug,
      viewerRole: base.role,
      state: base.state,
    }) !== null
  );
}
export function normalizeCreation(input: CreateInput): CreateInput | null {
  if (
    !input ||
    typeof input.slug !== 'string' ||
    typeof input.name !== 'string' ||
    typeof input.category !== 'string' ||
    typeof input.description !== 'string'
  )
    return null;
  const value = {
    slug: input.slug.trim().toLowerCase(),
    name: input.name.trim(),
    category: input.category.trim(),
    description: input.description.trim(),
  };
  return /^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$/.test(value.slug) && value.name && value.category
    ? value
    : null;
}
export function verificationReceipt(raw: unknown, pageId: string, ownerId: string): string | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  return isUuid(value.id) &&
    value.pageId === pageId &&
    value.requestedBy === ownerId &&
    value.state === 'PENDING' &&
    typeof value.createdAt === 'string' &&
    Number.isFinite(Date.parse(value.createdAt))
    ? value.id
    : null;
}
