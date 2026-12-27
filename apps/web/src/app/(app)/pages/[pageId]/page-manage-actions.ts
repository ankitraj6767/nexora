'use server';

import { api, ApiError } from '@/lib/api';
import { getT } from '@/i18n/server';
import type { MessageKey } from '@/i18n/translate';
import type { PageMemberView, PageReconcileReceipt, PageView, SearchResults } from '@/lib/types';
import {
  PAGE_SETTINGS_FIELDS,
  pageSettingsValues,
  planPageSettings,
  exactPageSettingsReceipt,
  type PageSettingField,
  type PageSettingsValues,
} from '@/lib/page-settings-receipt';
import { verifyCurrentPostOwner } from '@/lib/post-owner-scope';
import {
  currentRoleSearch,
  exactMemberTarget,
  exactOwnershipTarget,
  exactPageOwnerReceipt,
  validOwnershipTransfer,
  type PageOwnerTarget,
  exactRoleReceipt,
  isAssignablePageRole,
  pageRoleScope,
  validPageRoleTarget,
  visiblePageRoster,
  type PageRoleScope,
  type PageRoleTarget,
} from '@/lib/page-role-receipt';
import {
  exactReconcileReceipt,
  pageInsightsScope,
  validPageInsightsScope,
  type PageInsightsScope,
} from '@/lib/page-insights-receipt';
import type { ActionResult } from '../../actions';

/**
 * Page management: settings (`PATCH /pages/{id}`), roles (`GET/POST /pages/{id}/roles`,
 * `DELETE /pages/{id}/roles/{userId}`) and the follower recount (`POST /pages/{id}/insights/reconcile`).
 *
 * All admin-only on the server. Results, never throws — an uncaught throw in a Server Action renders the error
 * boundary, and "that link must be https" should appear beside the field, not as a crashed page.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Field = PageSettingField;
export interface EditPageState {
  error?: string;
  fieldErrors?: Partial<Record<Field, string>>;
  saved?: boolean;
  code?: string;
  values?: PageSettingsValues;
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

const EDIT_SCOPE = { code: 'PAGE_EDIT_SCOPE_CHANGED' } as const;
const EDIT_UNKNOWN = { code: 'PAGE_EDIT_UNCONFIRMED' } as const;
export async function updatePageSettings(
  pageId: string,
  viewerId: string,
  slug: string,
  baseline: PageSettingsValues,
  draft: PageSettingsValues,
): Promise<EditPageState> {
  const t = await getT();
  if (!UUID.test(pageId) || !(await verifyCurrentPostOwner(pageId, viewerId))) return EDIT_SCOPE;
  let current: PageView;
  try {
    current = await api<PageView>(`/api/v1/pages/${pageId}`, {
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
    });
  } catch {
    return EDIT_SCOPE;
  }
  const values = pageSettingsValues(current, pageId);
  if (!values || current.slug !== slug) return EDIT_SCOPE;
  const planned = planPageSettings(values, baseline, draft);
  if (planned.kind === 'conflict') return { code: 'PAGE_EDIT_CONFLICT' };
  if (planned.kind === 'unchanged') return { code: 'PAGE_EDIT_NO_CHANGES', values: planned.values };
  if (planned.kind === 'invalid')
    return {
      fieldErrors: Object.fromEntries(
        Object.entries(planned.fields).map(([key, message]) => [key, t(message)]),
      ),
    };
  try {
    const receipt = await api<PageView>(`/api/v1/pages/${pageId}`, {
      method: 'PATCH',
      body: planned.body,
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
    });
    const confirmed = exactPageSettingsReceipt(receipt, pageId, slug, planned.body);
    return confirmed ? { saved: true, values: confirmed } : EDIT_UNKNOWN;
  } catch (error) {
    if (error instanceof ApiError) {
      if ([401, 403, 404].includes(error.status)) return EDIT_SCOPE;
      if ([400, 422, 429].includes(error.status)) {
        const mapped: Partial<Record<Field, string>> = {};
        for (const name of PAGE_SETTINGS_FIELDS) {
          const code = error.fieldCode(name),
            message = error.fieldMessage(name);
          if (code || message) {
            const key = code ? FIELD_CODE_MESSAGES[`${name}:${code}`] : undefined;
            mapped[name] = key ? t(key) : (message ?? error.message);
          }
        }
        return Object.keys(mapped).length
          ? { fieldErrors: mapped }
          : { error: error.message || t('pages.edit.errors.generic') };
      }
    }
    return EDIT_UNKNOWN;
  }
}

// ------------------------------------------------------------------ roles

type PageRoleResult = ActionResult & { unconfirmed?: boolean };
const ROLE_UNKNOWN = { ok: false, unconfirmed: true } as const;
const ROLE_READ = { expectedStatus: 200, rejectRedirect: true, noRetry: true } as const;
/** Current visible roster is proof of the selected member row, not a count or evidence of hidden absence. */
async function currentPageRoleTarget(
  scope: PageRoleScope,
  target: PageRoleTarget,
): Promise<boolean> {
  if (
    !validPageRoleTarget(scope, target) ||
    !(await verifyCurrentPostOwner(scope.pageId, scope.viewerId))
  )
    return false;
  try {
    const page = await api<PageView>(`/api/v1/pages/${scope.pageId}`, ROLE_READ);
    const current = pageRoleScope(page, scope.pageId, scope.viewerId);
    if (current?.ownerId !== scope.ownerId) return false;
    const roster = visiblePageRoster(
      await api<PageMemberView[]>(`/api/v1/pages/${scope.pageId}/roles`, ROLE_READ),
      current,
    );
    if (!roster) return false;
    if (target.kind === 'member') return exactMemberTarget(roster, scope, target);
    const results = await api<SearchResults>(
      `/api/v1/search/users?q=${encodeURIComponent(target.query)}&limit=15`,
      ROLE_READ,
    );
    return (
      currentRoleSearch(results, scope, roster)?.some(
        (row) => row.userId === target.userId && row.handle === target.handle,
      ) === true
    );
  } catch {
    return false;
  }
}
async function roleFailure(error: unknown): Promise<PageRoleResult> {
  const t = await getT();
  if (error instanceof ApiError && [400, 422, 429].includes(error.status)) {
    const code = error.fieldCode('userId') ?? error.fieldCode('role') ?? error.code;
    const known: Record<string, MessageKey> = {
      SELF: 'pages.roles.errors.self',
      OWNER: 'pages.roles.errors.owner',
      LAST_ADMIN: 'pages.roles.errors.lastAdmin',
    };
    const key = known[code];
    return { ok: false, code, error: key ? t(key) : error.message };
  }
  return ROLE_UNKNOWN;
}
/** Native POST is a desired-state upsert, never proof that a hidden or absent role did not exist. */
export async function assignPageRole(
  scope: PageRoleScope,
  target: PageRoleTarget,
  role: string,
): Promise<PageRoleResult> {
  if (!isAssignablePageRole(role) || !(await currentPageRoleTarget(scope, target)))
    return ROLE_UNKNOWN;
  try {
    const rows = await api<PageMemberView[]>(`/api/v1/pages/${scope.pageId}/roles`, {
      method: 'POST',
      body: { userId: target.userId, role },
      ...ROLE_READ,
    });
    return exactRoleReceipt(rows, scope, target, role) ? { ok: true } : ROLE_UNKNOWN;
  } catch (error) {
    return roleFailure(error);
  }
}
export async function removePageRole(
  scope: PageRoleScope,
  target: PageRoleTarget,
): Promise<PageRoleResult> {
  if (target?.kind !== 'member' || !(await currentPageRoleTarget(scope, target)))
    return ROLE_UNKNOWN;
  try {
    await api<void>(`/api/v1/pages/${scope.pageId}/roles/${target.userId}`, {
      method: 'DELETE',
      expectedStatus: 204,
      rejectRedirect: true,
      noRetry: true,
    });
    return { ok: true };
  } catch (error) {
    return roleFailure(error);
  }
}

/** Explicit owner transfer to an existing displayed admin. Global eligibility is checked by native authority. */
export async function transferPageOwnership(
  scope: PageRoleScope,
  target: PageOwnerTarget,
  typedHandle: string,
): Promise<PageRoleResult> {
  if (
    !validOwnershipTransfer(scope, target, typedHandle) ||
    !(await verifyCurrentPostOwner(scope.pageId, scope.viewerId))
  )
    return ROLE_UNKNOWN;
  try {
    const page = await api<PageView>(`/api/v1/pages/${scope.pageId}`, ROLE_READ),
      current = pageRoleScope(page, scope.pageId, scope.viewerId);
    if (current?.ownerId !== scope.ownerId || typeof page.slug !== 'string' || !page.slug)
      return ROLE_UNKNOWN;
    const roster = visiblePageRoster(
      await api<PageMemberView[]>(`/api/v1/pages/${scope.pageId}/roles`, ROLE_READ),
      current,
    );
    if (!roster || !exactOwnershipTarget(roster, scope, target, typedHandle)) return ROLE_UNKNOWN;
    const receipt = await api<PageView>(`/api/v1/pages/${scope.pageId}/owner`, {
      method: 'POST',
      body: { newOwnerId: target.userId },
      ...ROLE_READ,
    });
    return exactPageOwnerReceipt(receipt, scope, target, page.slug) ? { ok: true } : ROLE_UNKNOWN;
  } catch (error) {
    if (
      error instanceof ApiError &&
      [400, 422].includes(error.status) &&
      error.fieldCode('newOwnerId') === 'OWNER_NOT_ELIGIBLE'
    )
      return { ok: false, error: (await getT())('pages.roles.transferNotEligible') };
    return ROLE_UNKNOWN;
  }
}

// ------------------------------------------------------------------ insights

/** Native current admin correction receipt; no inferred follower count and no replay. */
export async function reconcilePageFollowers(
  scope: PageInsightsScope,
): Promise<ActionResult & { receipt?: PageReconcileReceipt; unconfirmed?: boolean }> {
  const unknown = { ok: false, unconfirmed: true } as const;
  if (
    !validPageInsightsScope(scope) ||
    scope.role !== 'ADMIN' ||
    !(await verifyCurrentPostOwner(scope.pageId, scope.viewerId))
  )
    return unknown;
  try {
    const page = await api<PageView>(`/api/v1/pages/${scope.pageId}`, ROLE_READ);
    const current = pageInsightsScope(page, scope.pageId, scope.viewerId, scope.days);
    if (current?.ownerId !== scope.ownerId || current.role !== 'ADMIN') return unknown;
    const receipt = exactReconcileReceipt(
      await api<PageReconcileReceipt>(`/api/v1/pages/${scope.pageId}/insights/reconcile`, {
        method: 'POST',
        ...ROLE_READ,
      }),
    );
    return receipt ? { ok: true, receipt } : unknown;
  } catch (error) {
    if (error instanceof ApiError && [400, 422, 429].includes(error.status))
      return { ok: false, error: error.message };
    return unknown;
  }
}
