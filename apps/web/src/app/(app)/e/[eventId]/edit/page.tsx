import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { EventView, ProfileView } from '@/lib/types';
import { getT } from '@/i18n/server';
import { EditEventForm } from './EditEventForm';
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('events.editTitle'), robots: { index: false, follow: false } };
}

/**
 * Edit an event. Host or co-host, and only while it is scheduled — a cancelled or finished event is a record,
 * and the server refuses edits to it. Anybody else is sent back to the event rather than shown a form that would
 * 403 on save.
 */
export default async function EditEventPage({ params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  let event: EventView;
  let viewer: ProfileView;
  try {
    [event, viewer] = await Promise.all([
      api<EventView>(`/api/v1/events/${eventId}`, { expectedStatus: 200, rejectRedirect: true }),
      api<ProfileView>('/api/v1/users/me', { expectedStatus: 200, rejectRedirect: true }),
    ]);
  } catch (caught) {
    if (caught instanceof ApiError && caught.status === 404) {
      notFound();
    }
    throw caught;
  }
  if (!viewer.userId || event.id !== eventId || !event.canManage || event.state !== 'SCHEDULED') {
    redirect(`/e/${eventId}`);
  }
  const t = await getT();

  return (
    <div className="space-y-16">
      <div>
        <Link
          href={`/e/${eventId}`}
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>
          {t('events.backToEvent')}
        </Link>
        <h1 className="mt-4 text-xl">{t('events.editTitle')}</h1>
        <p className="mt-4 text-sm text-text-muted">{t('events.editLead')}</p>
      </div>
      <EditEventForm key={`${viewer.userId}:${event.id}`} event={event} viewerId={viewer.userId} />
    </div>
  );
}
