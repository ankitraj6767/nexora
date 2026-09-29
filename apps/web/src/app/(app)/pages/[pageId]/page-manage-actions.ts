'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { getT } from '@/i18n/server';
import type { MessageKey } from '@/i18n/translate';
import type { PageMemberView, PageReconcileReceipt, PageRole, PageView } from '@/lib/types';
import {
  PAGE_ADDRESS_MAX,
  ctaNeedsUrl,
  isPageCtaType,
  isValidContactEmail,
  isValidContactPhone,
  isValidCtaUrl,
  isValidWebsiteUrl,
} from '@/lib/page-contact';
import type { ActionResult } from '../../actions';

/**
 * Page management: settings (`PATCH /pages/{id}`), roles (`GET/POST /pages/{id}/roles`,
 * `DELETE /pages/{id}/roles/{userId}`) and the follower recount (`POST /pages/{id}/insights/reconcile`).
 *
 * All admin-only on the server. Results, never throws — an uncaught throw in a Server Action renders the error
 * boundary, and "that link must be https" should appear beside the field, not as a crashed page.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The editable fields, named as the server names them so a server field error lands on the right input. */
const FIELDS = [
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
type Field = (typeof FIELDS)[number];

export interface EditPageState {
  error?: string;
  fieldErrors?: Partial<Record<Field, string>>;
  saved?: boolean;
}

/** Server field codes with a localised sentence. Anything else shows the server's own message. */
const FIELD_CODE_MESSAGES: Record<string, MessageKey> = {
  'name:INVALID': 'pages.edit.errors.nameRequired',
  'category:REQUIRED': 'pages.edit.errors.categoryRequired',
  'contactEmail:INVALID': 'pages.edit.errors.invalidEmail',
  'contactPhone:INVALID': 'pages.edit.errors.invalidPhone',
  'contactAddress:TOO_LONG': 'pages.edit.errors.addressTooLong',
  'websiteUrl:INVALID_URL': 'pages.edit.errors.invalidWebsite',
  'ctaUrl:REQUIRED': 'pages.edit.errors.ctaUrlRequired',
  'ctaUrl:INVALID_URL': 'pages.edit.errors.invalidCtaUrl',
  'ctaType:UNSUPPORTED': 'pages.edit.errors.unsupportedCta',
  'ctaType:NEEDS_CONTACT_PHONE': 'pages.edit.errors.needsPhone',
  'ctaType:NEEDS_CONTACT_EMAIL': 'pages.edit.errors.needsEmail',
};

/** Reads a text field safely: a non-string entry (e.g. a file part) is treated as empty, not coerced. */
function field(formData: FormData, name: Field): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

export async function updatePageSettings(
  pageId: string,
  _previous: EditPageState,
  formData: FormData,
): Promise<EditPageState> {
  const t = await getT();
  if (!UUID.test(pageId)) {
    return { error: t('pages.edit.errors.generic') };
  }
  const values = Object.fromEntries(FIELDS.map((name) => [name, field(formData, name)])) as Record<
    Field,
    string
  >;

  // The same checks the server makes, so the common mistakes are reported without a round trip.
  const fieldErrors: Partial<Record<Field, string>> = {};
  if (!values.name) fieldErrors.name = t('pages.edit.errors.nameRequired');
  if (!values.category) fieldErrors.category = t('pages.edit.errors.categoryRequired');
  if (values.contactPhone && !isValidContactPhone(values.contactPhone)) {
    fieldErrors.contactPhone = t('pages.edit.errors.invalidPhone');
  }
  if (values.contactEmail && !isValidContactEmail(values.contactEmail)) {
    fieldErrors.contactEmail = t('pages.edit.errors.invalidEmail');
  }
  if (values.contactAddress.length > PAGE_ADDRESS_MAX) {
    fieldErrors.contactAddress = t('pages.edit.errors.addressTooLong');
  }
  if (values.websiteUrl && !isValidWebsiteUrl(values.websiteUrl)) {
    fieldErrors.websiteUrl = t('pages.edit.errors.invalidWebsite');
  }
  const ctaType = values.ctaType;
  if (ctaType && !isPageCtaType(ctaType)) {
    fieldErrors.ctaType = t('pages.edit.errors.unsupportedCta');
  } else if (isPageCtaType(ctaType)) {
    if (ctaNeedsUrl(ctaType)) {
      if (!values.ctaUrl) fieldErrors.ctaUrl = t('pages.edit.errors.ctaUrlRequired');
      else if (!isValidCtaUrl(values.ctaUrl)) {
        fieldErrors.ctaUrl = t('pages.edit.errors.invalidCtaUrl');
      }
    } else if (ctaType === 'CALL' && !values.contactPhone) {
      fieldErrors.ctaType = t('pages.edit.errors.needsPhone');
    } else if (ctaType === 'EMAIL' && !values.contactEmail) {
      fieldErrors.ctaType = t('pages.edit.errors.needsEmail');
    }
  }
  if (Object.keys(fieldErrors).length > 0) {
    return { fieldErrors };
  }

  /*
   * Every field is sent. On this endpoint a null leaves a field unchanged and an empty string clears it, so an
   * emptied input really does clear the stored value. Contact details are applied before the call to action
   * in the same request, so adding a phone and a Call button together works.
   */
  try {
    await api<PageView>(`/api/v1/pages/${pageId}`, {
      method: 'PATCH',
      body: {
        name: values.name,
        category: values.category,
        description: values.description,
        contactPhone: values.contactPhone,
        contactEmail: values.contactEmail,
        contactAddress: values.contactAddress,
        websiteUrl: values.websiteUrl,
        ctaType,
        ...(isPageCtaType(ctaType) && ctaNeedsUrl(ctaType) ? { ctaUrl: values.ctaUrl } : {}),
      },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      const mapped: Partial<Record<Field, string>> = {};
      for (const name of FIELDS) {
        const code = error.fieldCode(name);
        const message = error.fieldMessage(name);
        if (code || message) {
          const key = code ? FIELD_CODE_MESSAGES[`${name}:${code}`] : undefined;
          mapped[name] = key ? t(key) : (message ?? error.message);
        }
      }
      return Object.keys(mapped).length > 0
        ? { fieldErrors: mapped }
        : { error: error.message || t('pages.edit.errors.generic') };
    }
    return { error: t('pages.edit.errors.generic') };
  }
  revalidatePath(`/pages/${pageId}`);
  revalidatePath(`/pages/${pageId}/edit`);
  return { saved: true };
}

// ------------------------------------------------------------------ roles

/** Localised text for the roster refusals the server names with a field code. */
async function roleFailure(error: unknown): Promise<ActionResult> {
  const t = await getT();
  if (error instanceof ApiError) {
    const code = error.fieldCode('userId') ?? error.fieldCode('role') ?? error.code;
    const known: Record<string, MessageKey> = {
      SELF: 'pages.roles.errors.self',
      OWNER: 'pages.roles.errors.owner',
      LAST_ADMIN: 'pages.roles.errors.lastAdmin',
      CONFLICT: 'pages.roles.errors.full',
    };
    const key = known[code];
    return { ok: false, code, error: key ? t(key) : error.message };
  }
  return { ok: false, error: t('pages.roles.errors.generic') };
}

const ASSIGNABLE: readonly Exclude<PageRole, 'OWNER'>[] = ['ADMIN', 'EDITOR', 'ANALYST'];

/** Grants a role, or changes an existing one — the server's POST does both. */
export async function assignPageRole(
  pageId: string,
  userId: string,
  role: string,
): Promise<ActionResult> {
  if (
    !UUID.test(pageId) ||
    !UUID.test(userId) ||
    !(ASSIGNABLE as readonly string[]).includes(role)
  ) {
    return roleFailure(null);
  }
  try {
    await api<PageMemberView[]>(`/api/v1/pages/${pageId}/roles`, {
      method: 'POST',
      body: { userId, role },
    });
  } catch (error) {
    return roleFailure(error);
  }
  revalidatePath(`/pages/${pageId}/roles`);
  return { ok: true };
}

export async function removePageRole(pageId: string, userId: string): Promise<ActionResult> {
  if (!UUID.test(pageId) || !UUID.test(userId)) {
    return roleFailure(null);
  }
  try {
    await api<void>(`/api/v1/pages/${pageId}/roles/${userId}`, { method: 'DELETE' });
  } catch (error) {
    return roleFailure(error);
  }
  revalidatePath(`/pages/${pageId}/roles`);
  return { ok: true };
}

// ------------------------------------------------------------------ insights

/** Recounts followers from the follow rows. Admin only. `drift` is how far the stored total was off. */
export async function reconcilePageFollowers(
  pageId: string,
): Promise<ActionResult & { receipt?: PageReconcileReceipt }> {
  if (!UUID.test(pageId)) {
    return { ok: false };
  }
  try {
    const receipt = await api<PageReconcileReceipt>(`/api/v1/pages/${pageId}/insights/reconcile`, {
      method: 'POST',
    });
    revalidatePath(`/pages/${pageId}/insights`);
    revalidatePath(`/pages/${pageId}`);
    return { ok: true, receipt };
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false };
  }
}
