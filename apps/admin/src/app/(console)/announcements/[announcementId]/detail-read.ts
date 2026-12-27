import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import type { Announcement } from '@/lib/types';
import { isUuid } from '@/lib/validate';
import { announcementView } from '../receipt';
import { checkedAnnouncements } from '../list-read';

export function checkedSelectedAnnouncement(
  raw: unknown,
  announcementId: string,
): Announcement | null {
  if (!isUuid(announcementId)) return null;
  const item = announcementView(raw);
  if (item?.id.toLowerCase() !== announcementId.toLowerCase() || item.dismissals === undefined)
    return null;
  // The single staff read includes an exact count. The list deliberately does not.
  return checkedAnnouncements(
    { items: [{ ...item, dismissals: undefined }], totalCount: null, nextCursor: null },
    {},
  )
    ? item
    : null;
}
export async function readSelectedAnnouncement(
  announcementId: string,
): Promise<Read<Announcement>> {
  if (!isUuid(announcementId))
    return { status: 'error', message: 'Invalid selected announcement.' };
  try {
    const data = checkedSelectedAnnouncement(
      await api<unknown>('/api/v1/admin/announcements/' + encodeURIComponent(announcementId), {
        expectedStatus: 200,
        cache: 'no-store',
      }),
      announcementId,
    );
    return data === null
      ? { status: 'error', message: 'This announcement could not be confirmed.' }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      if (error.status === 404) return { status: 'not-found' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'This announcement could not be read. Try again.' };
  }
}
