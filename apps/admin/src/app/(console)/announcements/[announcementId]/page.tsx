import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ApiError, api, redirectUnauthenticated } from '@/lib/api';
import { Panel, NoAccess, ErrorState } from '../../Panel';
import { AnnouncementDetail } from '../AnnouncementDetail';
import { announcementView } from '../receipt';

export const metadata: Metadata = { title: 'Announcement' };

/**
 * One announcement: what it says, who it reaches, how many dismissed it, and the edit and withdraw
 * controls.
 *
 * `dismissals` is only on this single read, not the list. A withdrawn announcement renders without the
 * editor, because the server refuses to edit one (`409`) and a form that can only fail is a fake button.
 */
export default async function AnnouncementPage({
  params,
}: {
  params: Promise<{ announcementId: string }>;
}) {
  const { announcementId } = await params;
  let item;
  try {
    item = announcementView(
      await api<unknown>(`/api/v1/admin/announcements/${encodeURIComponent(announcementId)}`, {
        expectedStatus: 200,
        cache: 'no-store',
      }),
    );
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.status === 404) notFound();
      if (error.isForbidden) {
        return (
          <Panel title="Announcement">
            <NoAccess permission="admin:announcement:write" />
          </Panel>
        );
      }
      return (
        <Panel title="Announcement">
          <ErrorState message={error.message} requestId={error.requestId} />
        </Panel>
      );
    }
    return (
      <Panel title="Announcement">
        <ErrorState message="This announcement could not be read. Try again." />
      </Panel>
    );
  }
  if (item?.id !== announcementId) {
    return (
      <Panel title="Announcement">
        <ErrorState message="This announcement could not be confirmed." />
      </Panel>
    );
  }
  return <AnnouncementDetail key={item.id} initial={item} />;
}
