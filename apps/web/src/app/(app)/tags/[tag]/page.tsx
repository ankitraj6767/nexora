import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { HashtagSummary, Page, PostView, SearchResults, Trending } from '@/lib/types';
import { normaliseTag, tagPath } from '@/lib/hashtags';
import { getT } from '@/i18n/server';
import { PostCard } from '../../PostCard';
import { HashtagFollowButton } from './HashtagFollowButton';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ tag: string }>;
}): Promise<Metadata> {
  const { tag } = await params;
  const normalised = normaliseTag(decodeURIComponent(tag));
  // Inside `(app)`, so noindex is inherited; the title is only the tag the reader asked for.
  return { title: normalised ? `#${normalised}` : (await getT())('tags.metaTitle') };
}

/**
 * One hashtag: its header, its timeline, its trending context and related tags.
 *
 * <h2>Where the posts come from</h2>
 * `GET /hashtags/{tag}/posts` (`HashtagController#timeline`): newest first, a cursor page of full `PostView`s,
 * each gated for this viewer exactly like every other post list. Paged through the URL (`?cursor=`), like saved
 * posts, so "Show older" is a link that works without script and survives a reload.
 *
 * <h2>The header</h2>
 * `GET /hashtags/{tag}` gives the approximate post count and — for a signed-in reader — whether they follow the
 * tag, which is where the follow button starts from. A tag Trust & Safety has blocked is `404` on both routes,
 * and so a 404 here too.
 *
 * <h2>Trending and related</h2>
 * Trending is shown only when this tag is actually in the current trending set — "trending" is a claim, and the
 * server decides it. Related tags are the hashtag search's prefix matches for this tag, minus the tag itself.
 */

const LIMIT = 20;

/**
 * A cursor is the server's signed, opaque token (base64url, `SignedCursor`); only its size and alphabet are
 * checked before it is forwarded. Anything else is treated as the first page.
 */
const CURSOR = /^[A-Za-z0-9_\-=]{1,1024}$/;

export default async function TagPage({
  params,
  searchParams,
}: {
  params: Promise<{ tag: string }>;
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { tag: raw } = await params;
  const { cursor: rawCursor } = await searchParams;
  const tag = normaliseTag(decodeURIComponent(raw));
  if (!tag) {
    notFound();
  }
  const cursor = rawCursor && CURSOR.test(rawCursor) ? rawCursor : undefined;
  const t = await getT();
  const encoded = encodeURIComponent(tag);

  const timelineQuery = new URLSearchParams({ limit: String(LIMIT) });
  if (cursor) {
    timelineQuery.set('cursor', cursor);
  }

  const [summary, timeline, trending, related] = await Promise.all([
    api<HashtagSummary>(`/api/v1/hashtags/${encoded}`).catch((caught: unknown) =>
      caught instanceof ApiError && caught.status === 404 ? ('blocked' as const) : null,
    ),
    api<Page<PostView>>(`/api/v1/hashtags/${encoded}/posts?${timelineQuery.toString()}`).catch(
      (caught: unknown) =>
        caught instanceof ApiError && caught.status === 404 ? ('blocked' as const) : null,
    ),
    // Context only; the first page is where it belongs.
    cursor
      ? Promise.resolve(null)
      : api<Trending>('/api/v1/search/trending?limit=20').catch(() => null),
    !cursor && Array.from(tag).length >= 2
      ? api<SearchResults>(`/api/v1/search/hashtags?q=${encoded}&limit=8`).catch(() => null)
      : Promise.resolve(null),
  ]);

  if (summary === 'blocked' || timeline === 'blocked') {
    notFound();
  }

  const trendingTerm = trending?.terms.find((term) => normaliseTag(term.term) === tag);
  const relatedTags = (related?.results ?? [])
    .map((hit) => normaliseTag(hit.title))
    .filter((value): value is string => value !== null && value !== tag);
  const posts = timeline?.items ?? null;

  return (
    <div className="space-y-16">
      <header className="nx-card flex flex-wrap items-start justify-between gap-12 p-16">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-text">#{tag}</h1>
          <p className="mt-4 text-sm text-text-muted">{t('tags.lead', { tag })}</p>
          {summary ? (
            <p className="mt-4 text-xs text-text-muted">
              {t('tags.postCount', { count: summary.postCount })}
            </p>
          ) : null}
          {trendingTerm ? (
            <p className="mt-8 inline-flex rounded-full bg-accent-subtle px-8 py-2 text-xs font-medium text-accent-text">
              {t('tags.trendingNow', { count: trendingTerm.volume })}
            </p>
          ) : null}
          <p className="mt-8">
            <Link
              href={`/search?q=${encodeURIComponent(`#${tag}`)}`}
              className="nx-focusable rounded-sm text-xs text-accent-text hover:underline"
            >
              {t('tags.searchAll', { tag })}
            </Link>
          </p>
        </div>
        {/* Absent for an anonymous caller, so the button only exists where following can work. */}
        {summary?.following !== undefined ? (
          <HashtagFollowButton tag={tag} initialFollowing={summary.following} />
        ) : null}
      </header>

      {relatedTags.length > 0 ? (
        <nav aria-label={t('tags.related')} className="flex flex-wrap items-center gap-8">
          <span className="text-xs font-medium text-text-muted">{t('tags.related')}:</span>
          {relatedTags.map((value) => (
            <Link
              key={value}
              href={tagPath(value)}
              className="nx-focusable rounded-full border border-border px-8 py-2 text-xs text-accent-text hover:bg-surface-hover"
            >
              #{value}
            </Link>
          ))}
        </nav>
      ) : null}

      {posts === null ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{t('tags.loadError')}</p>
          <Link href={tagPath(tag)} className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : posts.length === 0 && !timeline?.nextCursor ? (
        <p className="nx-card p-32 text-center text-sm text-text-muted">
          {cursor ? t('tags.end', { tag }) : t('tags.empty', { tag })}
        </p>
      ) : (
        <>
          {posts.length > 0 ? (
            <ul className="space-y-16">
              {posts.map((post) => (
                <li key={post.id}>
                  <PostCard post={post} />
                </li>
              ))}
            </ul>
          ) : null}
          {/*
            A page can be shorter than the limit — even empty — while `nextCursor` still points to more,
            because every post is gated after the fetch. So the link follows the cursor, not the count.
          */}
          <div className="flex flex-wrap justify-center gap-8 pb-32">
            {cursor ? (
              <Link href={tagPath(tag)} className="nx-btn-ghost">
                {t('tags.newest')}
              </Link>
            ) : null}
            {timeline?.nextCursor ? (
              <Link
                href={`${tagPath(tag)}?${new URLSearchParams({ cursor: timeline.nextCursor }).toString()}`}
                className="nx-btn-secondary"
              >
                {t('tags.showOlder')}
              </Link>
            ) : (
              <p className="text-center text-sm text-text-muted">{t('tags.end', { tag })}</p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
