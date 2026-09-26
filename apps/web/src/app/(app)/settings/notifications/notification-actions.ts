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
  quietHoursStart?: number;
  quietHoursEnd?: number;
  pushAvailable: boolean;
  emailAvailable: boolean;
  customised: boolean;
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
    const view = await api<NotificationPreferencesView>(
      '/api/v1/users/me/notification-preferences',
      {
        method: 'PATCH',
        body: { categories: { [category]: enabled } },
      },
    );
    return { ok: true, view };
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: 'We could not save that change.' };
  }
}
