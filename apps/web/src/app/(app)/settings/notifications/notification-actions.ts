'use server';

import { api, ApiError } from '@/lib/api';
import type { ActionResult } from '../../actions';

import { completePreferences, type NotificationPreferencesView } from './notification-view';

export type { CategoryPreference, NotificationPreferencesView } from './notification-view';

const SAVE_FAILED = 'We could not save that change.';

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
