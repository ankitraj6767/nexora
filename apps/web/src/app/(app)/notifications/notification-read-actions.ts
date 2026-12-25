'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { api } from '@/lib/api';
import { notificationParams } from './paging';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** One explicit acknowledgement. The API matches the notification and authenticated recipient. */
export async function markNotificationRead(
  notificationId: string,
  tab: string,
  cursor?: string,
): Promise<never> {
  const params = notificationParams(tab, cursor);
  const validId = typeof notificationId === 'string' && UUID.test(notificationId);
  let acknowledged = false;

  if (validId) {
    try {
      await api<void>(`/api/v1/notifications/${notificationId}/read`, { method: 'POST' });
      acknowledged = true;
    } catch {
      // The next GET shows the same tray plus a localised failure, not a presumed read.
    }
  }

  if (acknowledged) {
    revalidatePath('/notifications');
  } else {
    params.set('readError', '1');
  }
  const query = params.size > 0 ? `?${params}` : '';
  const focus = validId ? `#notification-description-${notificationId}` : '';
  // A fresh GET confirms the view and badge, without coupling acknowledgement to a streamed render.
  redirect(`/notifications${query}${focus}`);
}

/** The backend marks the viewer's whole tray, not only the visible tab. */
export async function markAllNotificationsRead(tab: string, cursor?: string): Promise<never> {
  const params = notificationParams(tab, cursor);

  let acknowledged = false;
  try {
    const receipt = await api<unknown>('/api/v1/notifications/read-all', { method: 'POST' });
    acknowledged =
      typeof receipt === 'object' &&
      receipt !== null &&
      'marked' in receipt &&
      typeof receipt.marked === 'number' &&
      Number.isSafeInteger(receipt.marked) &&
      receipt.marked >= 0;
  } catch {
    // Show the refreshed tray and localised uncertainty without replaying the POST.
  }
  if (acknowledged) {
    revalidatePath('/notifications');
  } else {
    params.set('readError', 'all');
  }
  redirect(`/notifications${params.size > 0 ? `?${params}` : ''}`);
}
