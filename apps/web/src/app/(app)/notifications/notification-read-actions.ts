'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { api } from '@/lib/api';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const FILTERS = new Set(['mentions', 'requests', 'security']);

/** One explicit acknowledgement. The API matches the notification and authenticated recipient. */
export async function markNotificationRead(notificationId: string, tab: string): Promise<never> {
  const params = new URLSearchParams();
  if (typeof tab === 'string' && FILTERS.has(tab)) params.set('tab', tab);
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
