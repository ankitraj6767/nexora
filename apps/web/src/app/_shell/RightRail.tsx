import Link from 'next/link';
import { Suspense } from 'react';
import { api } from '@/lib/api';
import type { CommunityView, EventView, Page, RecommendationView, Trending } from '@/lib/types';
import { hydratePeople, personName } from '@/lib/people';
import { worthShowing } from '@/lib/recommendations';
import { compactCount } from '@/lib/format';
import { eventTime } from '@/lib/events';
import { getFormatLocale, getT } from '@/i18n/server';
import type { MessageKey } from '@/i18n/translate';
import { Avatar } from '../(app)/Avatar';
import { tagHref } from '@/lib/hashtags';

/**
 * The desktop right rail (brief §42): people, communities, trending, upcoming events.
 *
 * <h2>Why it exists now</h2>
 * The shell used to say this rail was absent because recommendations and trending had no endpoints. They do:
 * `/recommendations/people`, `/recommendations/communities`, `/search/trending` and `/events` all answer, so the
 * rail is built from them and nothing else.
 *
 * <h2>Each module fails alone</h2>
 * Every module is its own async Server Component inside its own `<Suspense>`, and each catches its own failure
 * and renders a one-line "not available" in its own card. So a slow recommender streams in late without holding
 * the feed hostage, and a failing one never reaches the page's error boundary. This is the rail's most important
 * property: it is supplementary, and supplementary content must never be the reason the main column breaks.
 *
 * <h2>Not cluttered</h2>
 * Three rows per module, links only. The follow/join/dismiss controls live on Discover, where there is room to
 * explain each suggestion; repeating them here would turn a glanceable column into a second Discover. An empty
 * module (a new account has nothing to recommend) renders nothing at all rather than a card announcing
 * emptiness beside every page.
 *
 * Only rendered at `xl` — below that the feed column needs the width more than a sidebar does.
 */
const PER_MODULE = 3;

function ModuleCard({
  heading,
  id,
  href,
  children,
}: {
  heading: string;
  id: string;
  href?: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="nx-card p-12">
      <div className="mb-8 flex items-center justify-between gap-8">
        <h2 id={id} className="text-sm font-semibold text-text">
          {heading}
        </h2>
        {href ? <SeeAll href={href} /> : null}
      </div>
      {children}
    </section>
  );
}

async function SeeAll({ href }: { href: string }) {
  const t = await getT();
  return (
    <Link href={href} className="nx-focusable rounded-sm text-xs text-accent-text hover:underline">
      {t('common.seeAll')}
    </Link>
  );
}

async function Unavailable() {
  const t = await getT();
  return <p className="text-xs text-text-muted">{t('rail.unavailable')}</p>;
}

function ModuleSkeleton({ heading }: { heading: string }) {
  return (
    <div className="nx-card space-y-8 p-12" aria-busy="true" aria-label={heading}>
      <div className="nx-skeleton h-16 w-1/2" />
      <div className="nx-skeleton h-32 w-full" />
      <div className="nx-skeleton h-32 w-full" />
    </div>
  );
}

async function PeopleModule() {
  const t = await getT();
  let picks: RecommendationView[];
  try {
    picks = await api<RecommendationView[]>(`/api/v1/recommendations/people?limit=${PER_MODULE}`);
  } catch {
    return (
      <ModuleCard heading={t('rail.people')} id="rail-people">
        <Unavailable />
      </ModuleCard>
    );
  }
  if (!worthShowing(picks)) {
    return null;
  }
  const people = await hydratePeople(picks.map((pick) => pick.candidateId));
  const rows = picks.map((pick) => people.get(pick.candidateId)).filter((p) => p?.handle);
  if (rows.length === 0) {
    return null;
  }
  return (
    <ModuleCard heading={t('rail.people')} id="rail-people" href="/discover">
      <ul className="space-y-4">
        {rows.map((person) =>
          person ? (
            <li key={person.userId}>
              <Link
                href={`/u/${person.handle}`}
                className="nx-focusable flex items-center gap-8 rounded-md p-4 hover:bg-surface-hover"
              >
                <Avatar displayName={personName(person)} size="sm" />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium text-text">
                    {personName(person)}
                  </span>
                  <span className="block truncate text-xs text-text-muted">@{person.handle}</span>
                </span>
              </Link>
            </li>
          ) : null,
        )}
      </ul>
    </ModuleCard>
  );
}

async function CommunitiesModule() {
  const t = await getT();
  let picks: RecommendationView[];
  try {
    picks = await api<RecommendationView[]>(
      `/api/v1/recommendations/communities?limit=${PER_MODULE}`,
    );
  } catch {
    return (
      <ModuleCard heading={t('rail.communities')} id="rail-communities">
        <Unavailable />
      </ModuleCard>
    );
  }
  if (!worthShowing(picks)) {
    return null;
  }
  // No batch endpoint for communities; three bounded reads, each allowed to fail alone (see Discover).
  const communities = (
    await Promise.all(
      picks.map((pick) =>
        api<CommunityView>(`/api/v1/communities/${pick.candidateId}`).catch(() => null),
      ),
    )
  ).filter((community): community is CommunityView => community !== null);
  if (communities.length === 0) {
    return null;
  }
  return (
    <ModuleCard heading={t('rail.communities')} id="rail-communities" href="/discover">
      <ul className="space-y-4">
        {communities.map((community) => (
          <li key={community.id}>
            <Link
              href={`/c/${community.slug}`}
              className="nx-focusable flex items-center gap-8 rounded-md p-4 hover:bg-surface-hover"
            >
              <Avatar displayName={community.name} size="sm" />
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium text-text">
                  {community.name}
                </span>
                <span className="block truncate text-xs text-text-muted">
                  {t('common.members', { count: community.memberCount })}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </ModuleCard>
  );
}

async function TrendingModule() {
  const [t, locale] = await Promise.all([getT(), getFormatLocale()]);
  let trending: Trending;
  try {
    trending = await api<Trending>('/api/v1/search/trending?limit=5');
  } catch {
    return (
      <ModuleCard heading={t('rail.trending')} id="rail-trending">
        <Unavailable />
      </ModuleCard>
    );
  }
  // Never computed: say nothing rather than claim nothing is trending (the distinction Discover draws too).
  if (!trending.computedAt) {
    return null;
  }
  return (
    <ModuleCard heading={t('rail.trending')} id="rail-trending" href="/discover">
      {trending.terms.length === 0 ? (
        <p className="text-xs text-text-muted">{t('rail.nothingTrending')}</p>
      ) : (
        <ul className="space-y-2">
          {trending.terms.map((term) => (
            <li key={term.term}>
              <Link
                href={tagHref(term.term) ?? `/search?q=${encodeURIComponent(term.term)}`}
                className="nx-focusable flex items-center justify-between gap-8 rounded-md p-4 hover:bg-surface-hover"
              >
                <span className="truncate text-sm font-medium text-text">{term.term}</span>
                <span className="shrink-0 text-xs text-text-muted">
                  {compactCount(term.volume, locale)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </ModuleCard>
  );
}

async function EventsModule() {
  const t = await getT();
  let events: Page<EventView>;
  try {
    events = await api<Page<EventView>>(`/api/v1/events?limit=${PER_MODULE}`);
  } catch {
    return (
      <ModuleCard heading={t('rail.events')} id="rail-events">
        <Unavailable />
      </ModuleCard>
    );
  }
  const upcoming = events.items.filter((event) => event.state === 'SCHEDULED').slice(0, PER_MODULE);
  if (upcoming.length === 0) {
    return null;
  }
  return (
    <ModuleCard heading={t('rail.events')} id="rail-events" href="/events">
      <ul className="space-y-4">
        {upcoming.map((event) => (
          <li key={event.id}>
            <Link
              href={`/e/${event.id}`}
              className="nx-focusable block rounded-md p-4 hover:bg-surface-hover"
            >
              <span className="block truncate text-sm font-medium text-text">{event.title}</span>
              <time dateTime={event.startsAt} className="block truncate text-xs text-text-muted">
                {eventTime(event.startsAt, event.timezone)}
              </time>
            </Link>
          </li>
        ))}
      </ul>
    </ModuleCard>
  );
}

const MODULES: { key: string; heading: MessageKey; Component: () => Promise<React.ReactNode> }[] = [
  { key: 'trending', heading: 'rail.trending', Component: TrendingModule },
  { key: 'people', heading: 'rail.people', Component: PeopleModule },
  { key: 'communities', heading: 'rail.communities', Component: CommunitiesModule },
  { key: 'events', heading: 'rail.events', Component: EventsModule },
];

export async function RightRail() {
  const t = await getT();
  return (
    <aside aria-label={t('rail.label')} className="hidden w-rail-right shrink-0 xl:block">
      <div className="sticky top-[calc(theme(height.header)+24px)] space-y-16">
        {MODULES.map(({ key, heading, Component }) => (
          <Suspense key={key} fallback={<ModuleSkeleton heading={t(heading)} />}>
            <Component />
          </Suspense>
        ))}
      </div>
    </aside>
  );
}
