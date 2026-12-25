import { api } from '@/lib/api';
import {
  completePreferences,
  isWholePreferenceJson,
  type NotificationPreferencesView,
} from './notification-view';

/** Do not show writable choices from an unconfirmed settings view. */
export async function readNotificationPreferences(): Promise<NotificationPreferencesView | null> {
  let wholeJson = false;
  const body = await api<unknown>('/api/v1/users/me/notification-preferences', {
    expectedStatus: 200,
    noRetry: true,
    boundedJsonBytes: 65536,
    rejectRedirect: true,
    onHeaders: (headers) => {
      wholeJson = isWholePreferenceJson(headers);
    },
  });
  // The native projection enumerates configurable categories even before any customization.
  return wholeJson && completePreferences(body) && body.categories.length > 0 ? body : null;
}
