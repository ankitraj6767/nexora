'use server';

import { api, ApiError } from '@/lib/api';
import type { ActionResult } from '../../actions';

export interface CategoryPreference {
  category: string;
  inApp: boolean;
  push: boolean;
  email: boolean;
}

export interface NotificationPreferencesView {
  categories: CategoryPreference[];
  previewMode: string;
  quietHoursStart?: number | null;
  quietHoursEnd?: number | null;
  pushAvailable: boolean;
  emailAvailable: boolean;
  customised: boolean;
}

const SAVE_FAILED = 'We could not save that change.';

function hour(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 23;
}

function completePreferences(value: unknown): value is NotificationPreferencesView {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const view = value as Record<string, unknown>;
  if (
    !Array.isArray(view.categories) ||
    view.categories.length > 64 ||
    (view.previewMode !== 'FULL' &&
      view.previewMode !== 'SENDER_ONLY' &&
      view.previewMode !== 'GENERIC') ||
    typeof view.customised !== 'boolean' ||
    typeof view.pushAvailable !== 'boolean' ||
    typeof view.emailAvailable !== 'boolean'
  )
    return false;
  if (
    !(view.quietHoursStart == null && view.quietHoursEnd == null) &&
    !(hour(view.quietHoursStart) && hour(view.quietHoursEnd))
  )
    return false;

  const seen = new Set<string>();
  for (const item of view.categories) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return false;
    const row = item as Record<string, unknown>;
    if (
      typeof row.category !== 'string' ||
      !/^[A-Z][A-Z0-9_]{0,63}$/.test(row.category) ||
      seen.has(row.category) ||
      typeof row.inApp !== 'boolean' ||
      typeof row.push !== 'boolean' ||
      typeof row.email !== 'boolean'
    )
      return false;
    seen.add(row.category);
  }
  return true;
}

/**
 * Sets the channels for one category.
 *
 * One category per call, and only that category: the API's PATCH applies what is present, so sending the
 * whole document from a stale page would silently revert a change made on another device.
 */
export async function setCategoryChannels(
  category: string,
  channels: { inApp: boolean; push: boolean; email: boolean },
): Promise<ActionResult & { view?: NotificationPreferencesView }> {
  const enabled = [
    ...(channels.inApp ? ['IN_APP'] : []),
    ...(channels.push ? ['PUSH'] : []),
    ...(channels.email ? ['EMAIL'] : []),
  ];
  try {
    let completeJson = false;
    const view = await api<unknown>('/api/v1/users/me/notification-preferences', {
      method: 'PATCH',
      body: { categories: { [category]: enabled } },
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
      onHeaders: (headers) => {
        completeJson =
          !headers.has('content-range') &&
          headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
      },
    });
    if (!completeJson || !completePreferences(view)) return { ok: false, error: SAVE_FAILED };
    return { ok: true, view };
  } catch (error) {
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: SAVE_FAILED };
  }
}
