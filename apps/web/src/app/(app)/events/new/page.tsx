import Link from 'next/link';
import type { Metadata } from 'next';
import { CreateEventForm } from './CreateEventForm';

export const metadata: Metadata = { title: 'Create an event' };

export default function NewEventPage() {
  return (
    <section aria-labelledby="new-event-heading" className="space-y-16">
      <div className="flex items-center gap-12">
        <Link href="/events" aria-label="Back to events" className="nx-btn-ghost px-8">
          <span aria-hidden="true">←</span>
        </Link>
        <h1 id="new-event-heading" className="text-xl font-bold text-text">
          Create an event
        </h1>
      </div>

      <CreateEventForm />
    </section>
  );
}
