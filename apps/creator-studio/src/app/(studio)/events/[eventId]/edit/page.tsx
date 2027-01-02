import type { Metadata } from 'next';
import Link from 'next/link';
import { AccessNotice, ErrorNote, PageHeader } from '@/components/ui';
import { readEditableEvent } from './actions';
import { EditEventForm } from './EditEventForm';
export const metadata: Metadata = {
  title: 'Edit event text',
  robots: { index: false, follow: false },
};
export default async function EditEventPage({ params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const result = await readEditableEvent(eventId);
  return (
    <div className="mx-auto max-w-feed">
      <PageHeader
        title="Edit event text"
        description="Update the title or description of your scheduled personal event."
        action={
          <Link href="/events" prefetch={false} className="nx-btn-secondary">
            Back to hosted events
          </Link>
        }
      />
      {result.status === 'ready' ? (
        <EditEventForm key={result.event.owner + ':' + result.event.id} initial={result.event} />
      ) : result.status === 'denied' ? (
        <AccessNotice what="this event" />
      ) : (
        <ErrorNote message="This scheduled personal hosted event could not be confirmed for text editing. Return to your hosted events to review it." />
      )}
    </div>
  );
}
