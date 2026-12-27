import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Panel, NoAccess, ErrorState } from '../../Panel';
import { AnnouncementDetail } from '../AnnouncementDetail';
import { readSelectedAnnouncement } from './detail-read';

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
  const result = await readSelectedAnnouncement(announcementId);
  if (result.status === 'not-found') notFound();
  if (result.status !== 'ok')
    return (
      <Panel title="Announcement">
        {result.status === 'forbidden' ? (
          <NoAccess permission="admin:announcement:write" />
        ) : (
          <ErrorState message={result.message} requestId={result.requestId} />
        )}
      </Panel>
    );
  const item = result.data;
  return <AnnouncementDetail key={item.id} initial={item} />;
}
