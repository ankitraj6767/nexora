'use server';

import { api } from '@/lib/api';
import type { ProfileView } from '@/lib/types';
import { notificationReadHref, isNotificationId } from './paging';

export type NotificationReadReceipt = { acknowledged: boolean; href: string };
async function currentViewer(expectedViewerId: string): Promise<boolean> {
  if (!isNotificationId(expectedViewerId)) return false;
  try {
    const me = await api<ProfileView>('/api/v1/users/me', {
      expectedStatus: 200,
      rejectRedirect: true,
    });
    return me?.userId === expectedViewerId;
  } catch {
    return false;
  }
}

/** Exact own 204 acknowledgement. Return a native navigation receipt, not a streamed redirect. */
export async function markNotificationRead(
  notificationId: string,
  tab: string,
  cursor: string | undefined,
  expectedViewerId: string,
): Promise<NotificationReadReceipt> {
  let acknowledged = false;
  if (isNotificationId(notificationId) && (await currentViewer(expectedViewerId))) {
    try {
      await api<void>(`/api/v1/notifications/${notificationId}/read`, {
        method: 'POST',
        expectedStatus: 204,
        noRetry: true,
        rejectRedirect: true,
      });
      acknowledged = true;
    } catch {
      // Fresh authorized row and error, no repeat on unknown response.
    }
  }
  return {
    acknowledged,
    href: notificationReadHref(tab, cursor, notificationId, acknowledged ? undefined : '1'),
  };
}

/** The backend marks the viewer's whole tray, not only the visible tab. */
export async function markAllNotificationsRead(
  tab: string,
  cursor: string | undefined,
  expectedViewerId: string,
): Promise<NotificationReadReceipt> {
  let acknowledged = false;
  if (await currentViewer(expectedViewerId)) {
    try {
      const receipt = await api<unknown>('/api/v1/notifications/read-all', {
        method: 'POST',
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
      });
      acknowledged =
        typeof receipt === 'object' &&
        receipt !== null &&
        'marked' in receipt &&
        typeof receipt.marked === 'number' &&
        Number.isSafeInteger(receipt.marked) &&
        receipt.marked >= 0;
    } catch {
      // Unavailable is not zero or confirmed. No repeat.
    }
  }
  return {
    acknowledged,
    href: notificationReadHref(tab, cursor, undefined, acknowledged ? undefined : 'all'),
  };
}
