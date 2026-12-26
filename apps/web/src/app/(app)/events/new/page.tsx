import Link from 'next/link';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import type { CommunityView, Page, ProfileView } from '@/lib/types';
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
  const [{ community }, communities, viewer] = await Promise.all([
    searchParams,
    hostableCommunities(),
    api<ProfileView>('/api/v1/users/me', { expectedStatus: 200, rejectRedirect: true }).catch(
      () => null,
    ),
  ]);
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

      {!viewer?.userId || (community !== undefined && initialCommunityId === undefined) ? (
        <div role="alert" className="nx-card p-16 space-y-8">
          <p>
            {t(
              community !== undefined && initialCommunityId === undefined
                ? 'events.form.communityUnavailable'
                : 'events.form.createError',
            )}
          </p>
          <a href="/events" className="nx-btn-secondary">
            {t('events.backToEvents')}
          </a>
        </div>
      ) : (
        <CreateEventForm
          key={viewer.userId}
          expectedViewerId={viewer.userId}
          communities={communities}
          initialCommunityId={initialCommunityId}
        />
      )}
    </section>
  );
}
