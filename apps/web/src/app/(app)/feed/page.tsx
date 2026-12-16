import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { FeedResponse, MetaConfig, ProfileView, SelfProfileFlags } from '@/lib/types';
import { getViewer } from '@/lib/viewer';
import { getT } from '@/i18n/server';
import type { MessageKey } from '@/i18n/translate';
import { Composer } from '../Composer';
import { RetryFeedButton } from './RetryFeedButton';
import { videoUploadAvailable } from '@/lib/capabilities';
import { getFeelings } from '@/lib/meta';
import { PostCard } from '../PostCard';
import { FeedImpressions } from '@/app/_analytics/FeedImpressions';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('feed.title') };
}

/**
 * Which feed, and the label and empty-state copy for each tab. `HOME` and `DISCOVER` are ranked; the others are not.
 *
 * `communities` is `GET /feed/communities`: posts from communities the viewer is an active member of, newest
 * first, with memberships resolved per request so leaving a community removes its posts immediately.
 */
const TABS = [
  {
    key: 'home',
    label: 'feed.forYou',
    path: '/api/v1/feed',
    empty: 'feed.emptyHome',
    emptyBody: 'feed.emptyHomeBody',
  },
  {
    key: 'following',
    label: 'feed.following',
    path: '/api/v1/feed/following',
    empty: 'feed.emptyFollowing',
    emptyBody: 'feed.emptyFollowingBody',
  },
  {
    key: 'friends',
    label: 'feed.friends',
    path: '/api/v1/feed/friends',
    empty: 'feed.emptyFriends',
    emptyBody: 'feed.emptyFriendsBody',
  },
  {
    key: 'communities',
    label: 'feed.communities',
    path: '/api/v1/feed/communities',
    empty: 'feed.emptyCommunities',
    emptyBody: 'feed.emptyCommunitiesBody',
  },
  // Recommended public posts from accounts the viewer does not follow (`GET /feed/discover`). Ranked by its own
  // formula, never mixed into Following; pages by `before` like the others.
  {
    key: 'discover',
    label: 'feed.discoverTab',
    path: '/api/v1/feed/discover',
    empty: 'feed.emptyDiscover',
    emptyBody: 'feed.emptyDiscoverBody',
  },
] as const satisfies readonly {
  key: string;
  label: MessageKey;
  path: string;
  empty: MessageKey;
  emptyBody: MessageKey;
}[];

export default async function FeedPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; before?: string }>;
}) {
  const { tab, before } = await searchParams;
  const t = await getT();
  const active = TABS.find((candidate) => candidate.key === tab) ?? TABS[0];

  let feed: FeedResponse | null = null;
  let error: string | null = null;
  let invalidBefore = false;

  try {
    const query = before ? `?limit=20&before=${encodeURIComponent(before)}` : '?limit=20';
    feed = await api<FeedResponse>(`${active.path}${query}`);
  } catch (caught) {
    // Rendered as an error state with a retry rather than thrown. Brief §44 requires a real error
    // state on every screen; throwing here would give Next's generic boundary instead.
    error = caught instanceof ApiError ? caught.message : t('feed.loadError');
    // The API reports a malformed timestamp as a validation error on the before parameter.
    invalidBefore =
      caught instanceof ApiError &&
      caught.code === 'VALIDATION_FAILED' &&
      caught.fieldCode('before') === 'INVALID_TYPE';
  }
  // The poll option ceiling is configuration; a failure falls back to today's value.
  const [meta, feelings, allowVideo, viewer] = await Promise.all([
    api<MetaConfig>('/api/v1/meta/config', { cache: 'force-cache' }).catch(() => null),
    getFeelings(),
    videoUploadAvailable(),
    // Shared with the layout's own read through `cache()`, so this costs no second request.
    getViewer().catch(() => null),
  ]);
  // Self-reads carry `canSchedulePosts`. Only an explicit false hides the scheduler; an older API that does
  // not send it keeps the option, and the server refuses a scheduled post it will not accept either way.
  const viewerId = viewer?.kind === 'signed-in' ? viewer.me.userId : undefined;
  const canSchedule =
    viewer?.kind !== 'signed-in' ||
    (viewer.me as ProfileView & SelfProfileFlags).canSchedulePosts !== false;

  // Visibility filters can leave a scanned page empty without exhausting the server cursor.
  const nextCursor = feed?.nextCursor;
  const canContinue =
    typeof nextCursor === 'string' && nextCursor.trim() !== '' && nextCursor !== before;
  const scannedEmpty = Boolean(before) || Boolean(nextCursor);

  const tabHref = (key: string, cursor?: string) => {
    const params = new URLSearchParams();
    if (key !== 'home') {
      params.set('tab', key);
    }
    if (cursor) {
      params.set('before', cursor);
    }
    const query = params.toString();
    return query ? `/feed?${query}` : '/feed';
  };

  return (
    <div className="space-y-16">
      <a href="#feed-tabs" className="nx-skip-link">
        {t('feed.skipToTabs')}
      </a>
      <Composer
        key={viewerId ? `owner:${viewerId}` : 'unknown-viewer'}
        draftOwner={viewerId}
        allowVideo={allowVideo}
        pollOptionsMax={meta?.pollOptionsMax ?? 4}
        feelings={feelings}
        canSchedule={canSchedule}
        gifSearch={Boolean(meta?.capabilities?.gifSearch)}
        gifProvider={meta?.gifProvider ?? null}
        homeFirstPage={
          viewerId && feed && !before && (tab === undefined || tab === 'home')
            ? { viewerId, ids: feed.items.map(({ id }) => id) }
            : null
        }
      />

      <nav
        id="feed-tabs"
        tabIndex={-1}
        aria-label={t('feed.tabs')}
        className="flex scroll-mt-[calc(theme(height.header)+16px)] gap-4 overflow-x-auto border-b border-border"
      >
        {TABS.map((candidate) => {
          const isActive = candidate.key === active.key;
          return (
            <Link
              key={candidate.key}
              href={tabHref(candidate.key)}
              aria-current={isActive ? 'page' : undefined}
              className={`nx-focusable -mb-1 flex min-h-tap shrink-0 items-center rounded-t-md border-b-2 px-16 text-sm font-medium transition-colors duration-fast ${
                isActive
                  ? 'border-accent text-text'
                  : 'border-transparent text-text-muted hover:text-text'
              }`}
            >
              {t(candidate.label)}
            </Link>
          );
        })}
      </nav>

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{error}</p>
          {invalidBefore ? (
            <Link href={tabHref(active.key)} prefetch={false} className="nx-btn-secondary mt-16">
              {t('common.retry')}
            </Link>
          ) : (
            <RetryFeedButton label={t('common.retry')} />
          )}
        </div>
      ) : null}

      {feed?.items.length === 0 ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">{t(scannedEmpty ? 'feed.emptyPage' : active.empty)}</h2>
          {scannedEmpty ? null : (
            <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
              {t(active.emptyBody)}
            </p>
          )}
          {!scannedEmpty && active.key === 'communities' ? (
            <Link href="/communities" className="nx-btn-secondary mt-16">
              {t('nav.communities')}
            </Link>
          ) : null}
        </div>
      ) : null}

      {feed && feed.items.length > 0 ? (
        <FeedImpressions feedKind={feed.kind} rankerVersion={feed.rankingVersion}>
          <ul className="space-y-16">
            {feed.items.map((post, position) => (
              <li
                key={post.id}
                data-impression-id={post.id}
                data-impression-position={position}
                data-impression-media={(post.media?.length ?? 0) > 0 ? '1' : '0'}
              >
                <PostCard post={post} />
              </li>
            ))}
          </ul>
        </FeedImpressions>
      ) : null}

      {canContinue ? (
        <div className="flex justify-center pb-32">
          <Link
            href={tabHref(active.key, nextCursor)}
            prefetch={false}
            className="nx-btn-secondary"
          >
            {t('common.showOlder')}
          </Link>
        </div>
      ) : feed && feed.items.length > 0 && nextCursor == null ? (
        <p className="pb-32 text-center text-sm text-text-muted">{t('feed.caughtUp')}</p>
      ) : null}
    </div>
  );
}
