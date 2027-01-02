import type { Metadata } from 'next';
import Link from 'next/link';
import { AccessNotice, ErrorNote, PageHeader } from '@/components/ui';
import { readOwnScope } from '../../pages/managed-pages-read';
import { CreateEventForm } from './CreateEventForm';
export const metadata: Metadata = {
  title: 'Create personal event',
  robots: { index: false, follow: false },
};
export default async function NewPersonalEventPage() {
  const scope = await readOwnScope();
  return (
    <div className="mx-auto max-w-feed">
      <PageHeader
        title="Create a personal event"
        description="Host a standalone event as your account."
        action={
          <Link href="/events" prefetch={false} className="nx-btn-secondary">
            Back to events
          </Link>
        }
      />
      {scope.status === 'ready' ? (
        <CreateEventForm key={scope.value.actor} owner={scope.value.actor} />
      ) : scope.status === 'denied' ? (
        <AccessNotice what="event creation" />
      ) : (
        <>
          <ErrorNote message="Your current account could not be confirmed." />
          <Link href="/events/new" prefetch={false} className="nx-btn-secondary">
            Try again
          </Link>
        </>
      )}
    </div>
  );
}
