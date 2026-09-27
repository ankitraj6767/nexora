import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { FeedResponse, MetaConfig } from '@/lib/types';
import { getT } from '@/i18n/server';
import type { MessageKey } from '@/i18n/translate';
import { Composer } from '../Composer';
import { videoUploadAvailable } from '@/lib/capabilities';
import { PostCard } from '../PostCard';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('feed.title') };
}

/** Which feed, and the label for each tab. `HOME` is ranked; the others never are. */
const TABS = [
  { key: 'home', label: 'feed.forYou', path: '/api/v1/feed' },
  { key: 'following', label: 'feed.following', path: '/api/v1/feed/following' },
  { key: 'friends', label: 'feed.friends', path: '/api/v1/feed/friends' },
] as const satisfies readonly { key: string; label: MessageKey; path: string }[];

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

  try {
    const query = before ? `?limit=20&before=${encodeURIComponent(before)}` : '?limit=20';
    feed = await api<FeedResponse>(`${active.path}${query}`);
  } catch (caught) {
    // Rendered as an error state with a retry rather than thrown. Brief §44 requires a real error
    // state on every screen; throwing here would give Next's generic boundary instead.
    error = caught instanceof ApiError ? caught.message : t('feed.loadError');
  }
  // The poll option ceiling is configuration; a failure falls back to today's value.
  const meta = await api<MetaConfig>('/api/v1/meta/config', { cache: 'force-cache' }).catch(
    () => null,
  );

  return (
    <div className="space-y-16">
      <Composer
        allowVideo={await videoUploadAvailable()}
        pollOptionsMax={meta?.pollOptionsMax ?? 4}
      />

      <nav aria-label={t('feed.tabs')} className="flex gap-4 border-b border-border">
        {TABS.map((candidate) => {
          const isActive = candidate.key === active.key;
          return (
            <Link
              key={candidate.key}
              href={candidate.key === 'home' ? '/feed' : `/feed?tab=${candidate.key}`}
              aria-current={isActive ? 'page' : undefined}
              className={`nx-focusable -mb-1 flex min-h-tap items-center rounded-t-md border-b-2 px-16 text-sm font-medium transition-colors duration-fast ${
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
          <Link href="/feed" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : null}

      {feed && feed.items.length === 0 ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">
            {active.key === 'friends'
              ? t('feed.emptyFriends')
              : active.key === 'following'
                ? t('feed.emptyFollowing')
                : t('feed.emptyHome')}
          </h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            {active.key === 'home'
              ? t('feed.emptyHomeBody')
              : active.key === 'friends'
                ? t('feed.emptyFriendsBody')
                : t('feed.emptyFollowingBody')}
          </p>
        </div>
      ) : null}

      {feed && feed.items.length > 0 ? (
        <>
          {/*
            A list, semantically. A screen reader announces "list, 20 items" and lets the user jump
            between them; a stack of divs gives no structure at all.
          */}
          <ul className="space-y-16">
            {feed.items.map((post) => (
              <li key={post.id}>
                <PostCard post={post} />
              </li>
            ))}
          </ul>

          {/*
            Paginated by cursor, and only when the server sends one. A short page is NOT the end of
            the feed — the privacy gate drops items during hydration — so `nextCursor` is the only
            end-of-feed signal, exactly as the API documents.
          */}
          {feed.nextCursor ? (
            <div className="flex justify-center pb-32">
              <Link
                href={
                  active.key === 'home'
                    ? `/feed?before=${encodeURIComponent(feed.nextCursor)}`
                    : `/feed?tab=${active.key}&before=${encodeURIComponent(feed.nextCursor)}`
                }
                className="nx-btn-secondary"
              >
                {t('common.showOlder')}
              </Link>
            </div>
          ) : (
            <p className="pb-32 text-center text-sm text-text-muted">{t('feed.caughtUp')}</p>
          )}
        </>
      ) : null}
    </div>
  );
}
