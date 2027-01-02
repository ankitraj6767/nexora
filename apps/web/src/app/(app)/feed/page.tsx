import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type {
  FeedResponse,
  RankedHomeResponse,
  MetaConfig,
  ProfileView,
  SelfProfileFlags,
} from '@/lib/types';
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
 * `communities` is `GET /feed/communities/page` for fresh signed navigation (`/feed/communities` remains
 * for legacy bookmarks): posts from communities the viewer is an active member of, newest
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

const homeCursor = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '';

function rankedPage(value: unknown, current?: string): value is RankedHomeResponse {
  if (!value || typeof value !== 'object') return false;
  const page = value as Partial<RankedHomeResponse>;
  if (
    page.kind !== 'HOME' ||
    !Array.isArray(page.items) ||
    page.items.length > 20 ||
    typeof page.followedSharePercent !== 'number' ||
    !Number.isSafeInteger(page.followedSharePercent) ||
    page.followedSharePercent < 0 ||
    page.followedSharePercent > 100 ||
    typeof page.rankingVersion !== 'number' ||
    !Number.isSafeInteger(page.rankingVersion) ||
    page.rankingVersion < 0 ||
    !page.items.every((item) => item && typeof item.id === 'string' && item.id !== '') ||
    new Set(page.items.map(({ id }) => id)).size !== page.items.length
  )
    return false;
  return page.continuation === 'MORE'
    ? homeCursor(page.nextCursor) && page.nextCursor !== current
    : (page.continuation === 'EXHAUSTED' || page.continuation === 'RETAINED_LIMIT') &&
        page.nextCursor === null;
}

type ChronologicalFeedResponse = Omit<FeedResponse, 'kind' | 'nextCursor'> & {
  kind: 'FOLLOWING' | 'FRIENDS' | 'COMMUNITIES';
  nextCursor: string | null;
};

function chronologicalPage(
  value: unknown,
  kind: ChronologicalFeedResponse['kind'],
  current?: string,
): value is ChronologicalFeedResponse {
  if (!value || typeof value !== 'object') return false;
  const page = value as Partial<ChronologicalFeedResponse>;
  return (
    page.kind === kind &&
    Array.isArray(page.items) &&
    page.items.length <= 20 &&
    page.items.every(
      (item) =>
        typeof item?.id === 'string' &&
        /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(item.id),
    ) &&
    new Set(page.items.map(({ id }) => id.toLowerCase())).size === page.items.length &&
    typeof page.followedSharePercent === 'number' &&
    Number.isSafeInteger(page.followedSharePercent) &&
    page.followedSharePercent >= 0 &&
    page.followedSharePercent <= 100 &&
    (kind !== 'COMMUNITIES' || page.followedSharePercent === 0) &&
    page.rankingVersion === 0 &&
    (page.nextCursor === null || (homeCursor(page.nextCursor) && page.nextCursor !== current))
  );
}

export default async function FeedPage({
  searchParams,
}: {
  searchParams: Promise<{
    tab?: string | string[];
    before?: string | string[];
    cursor?: string | string[];
    chronoCursor?: string | string[];
  }>;
}) {
  const { tab, before, cursor, chronoCursor } = await searchParams;
  const t = await getT();
  const active = TABS.find((candidate) => candidate.key === tab) ?? TABS[0];

  let feed: FeedResponse | RankedHomeResponse | ChronologicalFeedResponse | null = null;
  let error: string | null = null;
  let restart = false;
  let retainedLimit = false;

  // Start the current metadata read with the other independent reads. A first HOME read
  // opts in only on explicit current support; legacy bookmarks/tabs retain their old mode.
  const firstHome =
    (tab === undefined || tab === 'home') &&
    before === undefined &&
    cursor === undefined &&
    chronoCursor === undefined;
  const metaRead = api<MetaConfig>('/api/v1/meta/config', {
    cache: firstHome ? 'no-store' : 'force-cache',
  }).catch(() => null);
  const sideReads = Promise.all([
    getFeelings(),
    videoUploadAvailable(),
    getViewer().catch(() => null),
  ]);
  const homeMeta = firstHome ? await metaRead : null;
  const ranked =
    active.key === 'home' &&
    (cursor !== undefined ||
      (firstHome && homeMeta?.capabilities?.rankedHomeContinuation === true));
  const chronoTab = tab === 'following' || tab === 'friends' || tab === 'communities';
  const chronological = chronoTab && before === undefined && cursor === undefined;
  const invalidChrono =
    chronoCursor !== undefined &&
    (!chronoTab || before !== undefined || cursor !== undefined || !homeCursor(chronoCursor));
  try {
    if (invalidChrono || Array.isArray(before)) {
      error = t('feed.chronologicalReview');
      restart = true;
    } else if (
      cursor !== undefined &&
      ((tab !== undefined && tab !== 'home') || before !== undefined || !homeCursor(cursor))
    ) {
      error = t('feed.rankedReview');
      restart = true;
    } else if (ranked) {
      const query = new URLSearchParams({ limit: '20' });
      if (homeCursor(cursor)) query.set('cursor', cursor);
      const result = await api<unknown>(`/api/v1/feed/home/page?${query}`, {
        expectedStatus: 200,
        rejectRedirect: true,
      });
      if (!rankedPage(result, homeCursor(cursor) ? cursor : undefined)) {
        error = t('feed.rankedReview');
        restart = true;
      } else {
        feed = result;
        retainedLimit = result.continuation === 'RETAINED_LIMIT';
      }
    } else if (chronological) {
      const query = new URLSearchParams({ limit: '20' });
      if (homeCursor(chronoCursor)) query.set('cursor', chronoCursor);
      const path =
        tab === 'following'
          ? '/api/v1/feed/following/page'
          : tab === 'friends'
            ? '/api/v1/feed/friends/page'
            : '/api/v1/feed/communities/page';
      const result = await api<unknown>(`${path}?${query}`, {
        expectedStatus: 200,
        rejectRedirect: true,
        noRetry: true,
      });
      if (
        !chronologicalPage(
          result,
          tab === 'following' ? 'FOLLOWING' : tab === 'friends' ? 'FRIENDS' : 'COMMUNITIES',
          homeCursor(chronoCursor) ? chronoCursor : undefined,
        )
      ) {
        error = t('feed.loadError');
      } else {
        feed = result;
      }
    } else {
      const query = before ? `?limit=20&before=${encodeURIComponent(before)}` : '?limit=20';
      feed = await api<FeedResponse>(`${active.path}${query}`);
    }
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : t('feed.loadError');
    if (chronological) {
      restart =
        caught instanceof ApiError && caught.status === 400 && caught.code === 'INVALID_CURSOR';
      if (restart) error = t('feed.chronologicalReview');
    } else if (ranked) {
      restart =
        caught instanceof ApiError && caught.status === 400 && caught.code === 'INVALID_CURSOR';
      if (restart) error = t('feed.rankedReview');
    } else {
      restart =
        caught instanceof ApiError &&
        caught.code === 'VALIDATION_FAILED' &&
        caught.fieldCode('before') === 'INVALID_TYPE';
    }
  }
  const [meta, [feelings, allowVideo, viewer]] = await Promise.all([metaRead, sideReads]);
  // Self-reads carry `canSchedulePosts`. Only an explicit false hides the scheduler; an older API that does
  // not send it keeps the option, and the server refuses a scheduled post it will not accept either way.
  const viewerId = viewer?.kind === 'signed-in' ? viewer.me.userId : undefined;
  const canSchedule =
    viewer?.kind !== 'signed-in' ||
    (viewer.me as ProfileView & SelfProfileFlags).canSchedulePosts !== false;

  // Visibility filters can leave a scanned page empty without exhausting the server cursor.
  const nextCursor = feed?.nextCursor;
  const canContinue =
    typeof nextCursor === 'string' &&
    nextCursor.trim() !== '' &&
    nextCursor !== (ranked ? cursor : chronological ? chronoCursor : before);
  const scannedEmpty =
    Boolean(before) ||
    cursor !== undefined ||
    chronoCursor !== undefined ||
    Boolean(nextCursor) ||
    retainedLimit;

  const tabHref = (key: string, cursor?: string) => {
    const params = new URLSearchParams();
    if (key !== 'home') {
      params.set('tab', key);
    }
    if (cursor) {
      params.set(
        ranked && key === 'home'
          ? 'cursor'
          : chronological && key === active.key
            ? 'chronoCursor'
            : 'before',
        cursor,
      );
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
          viewerId &&
          feed &&
          !before &&
          cursor === undefined &&
          chronoCursor === undefined &&
          (tab === undefined || tab === 'home')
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
            <a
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
            </a>
          );
        })}
      </nav>

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{error}</p>
          {restart && (chronological || invalidChrono) ? (
            <a href={tabHref(active.key)} className="nx-btn-secondary mt-16">
              {t('feed.rankedRestart')}
            </a>
          ) : restart ? (
            <Link href={tabHref(active.key)} prefetch={false} className="nx-btn-secondary mt-16">
              {t(ranked || cursor !== undefined ? 'feed.rankedRestart' : 'common.retry')}
            </Link>
          ) : chronological ? (
            <a
              href={tabHref(active.key, homeCursor(chronoCursor) ? chronoCursor : undefined)}
              className="nx-btn-secondary mt-16"
            >
              {t('common.retry')}
            </a>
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

      {retainedLimit ? (
        <div className="space-y-8 pb-32 text-center text-sm text-text-muted">
          <p>{t('feed.rankedRetainedLimit')}</p>
          <Link href={tabHref(active.key)} prefetch={false} className="nx-btn-secondary">
            {t('feed.rankedRestart')}
          </Link>
        </div>
      ) : canContinue ? (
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
