import { isUuid } from '../content/post-receipt';
import type { PageState } from '@/lib/types';
export const PAGE_FIELDS = [
  'name',
  'category',
  'description',
  'contactEmail',
  'contactPhone',
  'contactAddress',
  'websiteUrl',
  'ctaType',
  'ctaUrl',
] as const;
export const PAGE_ADDRESS_MAX = 300;
export const CTA_TYPES = [
  'LEARN_MORE',
  'SHOP_NOW',
  'SIGN_UP',
  'CONTACT_US',
  'BOOK_NOW',
  'DOWNLOAD',
  'WATCH_VIDEO',
  'CALL',
  'EMAIL',
] as const;
export function needsCtaUrl(type: string): boolean {
  return type !== '' && type !== 'CALL' && type !== 'EMAIL';
}
// A stored native URI is authoritative: Java's URI parser is not identical to WHATWG URL.
function validNativeCta(values: PageFields): boolean {
  const { ctaType: type, ctaUrl: url } = values;
  if (type === '') return url === '';
  if (!CTA_TYPES.some((candidate) => candidate === type)) return false;
  if (type === 'CALL') return url === '' && Boolean(values.contactPhone.trim());
  if (type === 'EMAIL') return url === '' && Boolean(values.contactEmail.trim());
  return Boolean(url.trim());
}
export function validCta(values: PageFields): boolean {
  const type = values.ctaType.trim(),
    url = values.ctaUrl.trim();
  if (type === '') return url === '';
  if (!CTA_TYPES.some((candidate) => candidate === type)) return false;
  if (type === 'CALL') return url === '' && Boolean(values.contactPhone.trim());
  if (type === 'EMAIL') return url === '' && Boolean(values.contactEmail.trim());
  if (url.length > 500 || /\s/.test(url) || !/^https:\/\//i.test(url)) return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname.includes('.') &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}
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
  if (!values.name || !values.category || !validNativeCta(values)) return null;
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
// Match Java String.trim() for free-text address, preserving non-ASCII spacing.
function trimAddress(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) <= 32) start++;
  while (end > start && value.charCodeAt(end - 1) <= 32) end--;
  return value.slice(start, end);
}
export function pageChanges(base: ManagedPage, draft: PageFields): Partial<PageFields> {
  const changes: Partial<PageFields> = {};
  for (const field of PAGE_FIELDS) {
    const value = field === 'contactAddress' ? trimAddress(draft[field]) : draft[field].trim();
    if (value !== base.values[field]) changes[field] = value;
  }
  // The native sparse PATCH applies a CTA only when ctaType is supplied. Send the pair
  // together for a changed type, URL or explicit clear; omit both for unrelated edits.
  if (changes.ctaType !== undefined || changes.ctaUrl !== undefined) {
    changes.ctaType = draft.ctaType.trim();
    changes.ctaUrl = draft.ctaUrl.trim();
  }
  return changes;
}
/** The CTA pair and its selected contact destination are one reviewed intent. */
function editFields(
  base: ManagedPage,
  changes: Partial<PageFields>,
  observed: ManagedPage,
): Set<PageField> {
  const fields = new Set<PageField>(PAGE_FIELDS.filter((field) => changes[field] !== undefined));
  const intended = changes.ctaType ?? base.values.ctaType;
  if (fields.has('ctaType') || fields.has('ctaUrl')) {
    if (intended === 'CALL') fields.add('contactPhone');
    if (intended === 'EMAIL') fields.add('contactEmail');
  }
  const types = [base.values.ctaType, intended, observed.values.ctaType];
  if (
    (changes.contactPhone !== undefined && types.includes('CALL')) ||
    (changes.contactEmail !== undefined && types.includes('EMAIL'))
  ) {
    fields.add('ctaType');
    fields.add('ctaUrl');
  }
  return fields;
}
export function matchesPageEditBase(
  base: ManagedPage,
  changes: Partial<PageFields>,
  current: ManagedPage,
): boolean {
  return (
    samePage(base, current) &&
    base.state === current.state &&
    [...editFields(base, changes, current)].every(
      (field) => current.values[field] === base.values[field],
    )
  );
}
export function matchesPageEdit(
  base: ManagedPage,
  changes: Partial<PageFields>,
  actual: ManagedPage,
): boolean {
  return (
    samePage(base, actual) &&
    base.state === actual.state &&
    [...editFields(base, changes, actual)].every(
      (field) => actual.values[field] === (changes[field] ?? base.values[field]),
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
