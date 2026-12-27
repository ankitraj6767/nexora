import type { PageView } from './types';
import type { MessageKey } from '@/i18n/translate';
import {
  PAGE_ADDRESS_MAX,
  PAGE_EMAIL_MAX,
  PAGE_PHONE_MAX,
  PAGE_URL_MAX,
  ctaNeedsUrl,
  isPageCtaType,
  isValidContactEmail,
  isValidContactPhone,
  isValidCtaUrl,
  isValidWebsiteUrl,
} from './page-contact';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export function pageSettingsId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}
export const PAGE_SETTINGS_FIELDS = [
  'name',
  'category',
  'description',
  'contactPhone',
  'contactEmail',
  'contactAddress',
  'websiteUrl',
  'ctaType',
  'ctaUrl',
] as const;
export type PageSettingField = (typeof PAGE_SETTINGS_FIELDS)[number];
export type PageSettingsValues = Record<PageSettingField, string>;
type Patch = Partial<PageSettingsValues>;
export type PageSettingsPlan =
  | { kind: 'change'; body: Patch }
  | { kind: 'unchanged'; values: PageSettingsValues }
  | { kind: 'invalid'; fields: Partial<Record<PageSettingField, MessageKey>> }
  | { kind: 'conflict' };
export function pageSettingsValues(
  page: PageView | undefined,
  pageId: string,
): PageSettingsValues | null {
  if (
    !pageSettingsId(pageId) ||
    page?.id !== pageId ||
    page.viewerRole !== 'ADMIN' ||
    typeof page.name !== 'string' ||
    !page.name.trim() ||
    typeof page.category !== 'string' ||
    !page.category.trim() ||
    typeof page.slug !== 'string' ||
    !page.slug.trim()
  )
    return null;
  for (const key of PAGE_SETTINGS_FIELDS)
    if (page[key] != null && typeof page[key] !== 'string') return null;
  if (page.ctaType != null && !isPageCtaType(page.ctaType)) return null;
  return {
    name: page.name,
    category: page.category,
    description: page.description ?? '',
    contactPhone: page.contactPhone ?? '',
    contactEmail: page.contactEmail ?? '',
    contactAddress: page.contactAddress ?? '',
    websiteUrl: page.websiteUrl ?? '',
    ctaType: page.ctaType ?? '',
    ctaUrl: page.ctaUrl ?? '',
  };
}
function normalized(value: PageSettingsValues): PageSettingsValues | null {
  if (!value || PAGE_SETTINGS_FIELDS.some((key) => typeof value[key] !== 'string')) return null;
  return Object.fromEntries(
    PAGE_SETTINGS_FIELDS.map((key) => [key, value[key].trim()]),
  ) as PageSettingsValues;
}
const REGULAR_SETTINGS = [
  'name',
  'category',
  'description',
  'contactPhone',
  'contactEmail',
  'contactAddress',
  'websiteUrl',
] as const;
export function requestedPageSettingsPatch(
  baseline: PageSettingsValues,
  draft: PageSettingsValues,
): Patch | null {
  const base = normalized(baseline),
    desired = normalized(draft);
  if (!base || !desired) return null;
  const body: Patch = {};
  for (const key of REGULAR_SETTINGS) {
    if (base[key] !== desired[key]) body[key] = desired[key];
  }
  const ctaChanged =
    base.ctaType !== desired.ctaType ||
    (isPageCtaType(desired.ctaType) &&
      ctaNeedsUrl(desired.ctaType) &&
      base.ctaUrl !== desired.ctaUrl);
  if (ctaChanged) {
    body.ctaType = desired.ctaType;
    if (isPageCtaType(desired.ctaType) && ctaNeedsUrl(desired.ctaType))
      body.ctaUrl = desired.ctaUrl;
  }
  return body;
}
export function confirmedPageSettingsValues(
  values: PageSettingsValues | undefined,
  body: Patch,
): values is PageSettingsValues {
  if (
    !values ||
    !normalized(values) ||
    !values.name.trim() ||
    !values.category.trim() ||
    (values.ctaType !== '' && !isPageCtaType(values.ctaType))
  )
    return false;
  for (const key of PAGE_SETTINGS_FIELDS) {
    if (body[key] !== undefined && values[key] !== body[key]) return false;
  }
  if (body.ctaType !== undefined) {
    if (!body.ctaType) {
      if (values.ctaType !== '' || values.ctaUrl !== '') return false;
    } else if (isPageCtaType(body.ctaType) && !ctaNeedsUrl(body.ctaType) && values.ctaUrl !== '')
      return false;
  }
  return true;
}
/** Diff against the rendered baseline, compare only edited fields in the fresh native current page,
 * and never include untouched fields. Native row lock serializes writes; this preflight does not
 * claim same-field optimistic versioning after the read. */
export function planPageSettings(
  current: PageSettingsValues,
  baseline: PageSettingsValues,
  draft: PageSettingsValues,
): PageSettingsPlan {
  const base = normalized(baseline),
    desired = normalized(draft),
    fresh = normalized(current);
  if (!base || !desired || !fresh) return { kind: 'conflict' };
  const body = requestedPageSettingsPatch(base, desired),
    fields: Partial<Record<PageSettingField, MessageKey>> = {};
  if (!body) return { kind: 'conflict' };
  for (const key of REGULAR_SETTINGS) {
    if (body[key] !== undefined && fresh[key] !== base[key]) return { kind: 'conflict' };
  }
  const ctaChanged = body.ctaType !== undefined;
  if (ctaChanged && (fresh.ctaType !== base.ctaType || fresh.ctaUrl !== base.ctaUrl))
    return { kind: 'conflict' };
  if (body.name !== undefined && (!body.name || body.name.length > 120))
    fields.name = 'pages.edit.errors.nameRequired';
  if (body.category !== undefined && (!body.category || body.category.length > 48))
    fields.category = 'pages.edit.errors.categoryRequired';
  if (body.description !== undefined && body.description.length > 2000)
    fields.description = 'pages.edit.errors.generic';
  if (
    body.contactPhone &&
    (body.contactPhone.length > PAGE_PHONE_MAX || !isValidContactPhone(body.contactPhone))
  )
    fields.contactPhone = 'pages.edit.errors.invalidPhone';
  if (
    body.contactEmail &&
    (body.contactEmail.length > PAGE_EMAIL_MAX || !isValidContactEmail(body.contactEmail))
  )
    fields.contactEmail = 'pages.edit.errors.invalidEmail';
  if (body.contactAddress !== undefined && body.contactAddress.length > PAGE_ADDRESS_MAX)
    fields.contactAddress = 'pages.edit.errors.addressTooLong';
  if (
    body.websiteUrl &&
    (body.websiteUrl.length > PAGE_URL_MAX || !isValidWebsiteUrl(body.websiteUrl))
  )
    fields.websiteUrl = 'pages.edit.errors.invalidWebsite';
  const effective = { ...fresh, ...body };
  if (
    ctaChanged ||
    (body.contactPhone !== undefined && effective.ctaType === 'CALL') ||
    (body.contactEmail !== undefined && effective.ctaType === 'EMAIL')
  ) {
    if (effective.ctaType && !isPageCtaType(effective.ctaType))
      fields.ctaType = 'pages.edit.errors.unsupportedCta';
    else if (isPageCtaType(effective.ctaType)) {
      if (ctaNeedsUrl(effective.ctaType)) {
        if (!effective.ctaUrl) fields.ctaUrl = 'pages.edit.errors.ctaUrlRequired';
        else if (effective.ctaUrl.length > PAGE_URL_MAX || !isValidCtaUrl(effective.ctaUrl))
          fields.ctaUrl = 'pages.edit.errors.invalidCtaUrl';
      } else if (effective.ctaType === 'CALL' && !effective.contactPhone)
        fields.ctaType = 'pages.edit.errors.needsPhone';
      else if (effective.ctaType === 'EMAIL' && !effective.contactEmail)
        fields.ctaType = 'pages.edit.errors.needsEmail';
    }
  }
  if (Object.keys(fields).length) return { kind: 'invalid', fields };
  return Object.keys(body).length ? { kind: 'change', body } : { kind: 'unchanged', values: fresh };
}
export function exactPageSettingsReceipt(
  page: PageView | undefined,
  pageId: string,
  slug: string,
  body: Patch,
): PageSettingsValues | null {
  const values = pageSettingsValues(page, pageId);
  return values && page?.slug === slug && confirmedPageSettingsValues(values, body) ? values : null;
}
