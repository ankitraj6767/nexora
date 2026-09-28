import Link from 'next/link';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import type { CommunityView, Page } from '@/lib/types';
import { getT } from '@/i18n/server';
import { CreateEventForm, type HostableCommunity } from './CreateEventForm';
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('events.createAnEvent') };
}

/** `/communities/mine` caps a page at 50 and never returns a cursor, so this is every membership it will give. */
const COMMUNITY_LIMIT = 50;

/**
 * The communities the caller can host a `COMMUNITY` event in.
 *
 * The server's rule is: readable, an active membership, and not banned. `/communities/mine` already returns only
 * active memberships, so the remaining filter is the ban, which outlives membership. A failure here is not the
 * page: it only means the community option is not offered.
 */
async function hostableCommunities(): Promise<HostableCommunity[]> {
  try {
    const mine = await api<Page<CommunityView>>(
      `/api/v1/communities/mine?limit=${COMMUNITY_LIMIT}`,
    );
    return mine.items
      .filter((community) => community.viewerRole && !community.viewerBanned && community.canRead)
      .map((community) => ({ id: community.id, name: community.name, slug: community.slug }));
  } catch {
    return [];
  }
}

export default async function NewEventPage({
  searchParams,
}: {
  searchParams: Promise<{ community?: string }>;
}) {
  const [{ community }, communities] = await Promise.all([searchParams, hostableCommunities()]);
  // A preselection only counts when it names one of the caller's own communities.
  const t = await getT();
  const initialCommunityId = communities.some((c) => c.id === community) ? community : undefined;

  return (
    <section aria-labelledby="new-event-heading" className="space-y-16">
      <div className="flex items-center gap-12">
        <Link href="/events" aria-label={t('events.backToEvents')} className="nx-btn-ghost px-8">
          <span aria-hidden="true">←</span>
        </Link>
        <h1 id="new-event-heading" className="text-xl font-bold text-text">
          {t('events.createAnEvent')}
        </h1>
      </div>

      <CreateEventForm communities={communities} initialCommunityId={initialCommunityId} />
    </section>
  );
}
