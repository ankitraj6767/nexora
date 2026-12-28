import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { tagPath } from '@/lib/hashtags';
import { readTagPage, routeTag, tagViewer } from '@/lib/tag-page';
import { getViewer } from '@/lib/viewer';
import { getT } from '@/i18n/server';
import { PostCard } from '../../PostCard';
import { HashtagFollowButton } from './HashtagFollowButton';
import { TagOwnerScope } from './TagOwnerScope';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ tag: string }>;
}): Promise<Metadata> {
  const { tag } = await params;
  const normalised = routeTag(tag);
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

export default async function TagPage({
  params,
  searchParams,
}: {
  params: Promise<{ tag: string }>;
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const { tag: raw } = await params;
  const { cursor: rawCursor } = await searchParams;
  const tag = routeTag(raw);
  if (!tag) notFound();
  const [t, viewer] = await Promise.all([getT(), getViewer().catch(() => null)]);
  const viewerId =
    viewer?.kind === 'signed-in' && tagViewer(viewer.me?.userId) ? viewer.me.userId : undefined;
  const read = await readTagPage(viewerId, tag, rawCursor);
  if (read.kind === 'denied') notFound();
  if (read.kind !== 'ready') {
    return (
      <div className="space-y-16">
        <h1 className="text-xl font-bold text-text">#{tag}</h1>
        <div role="alert" className="nx-card p-24 text-center space-y-8">
          <p>{t(read.kind === 'invalid-cursor' ? 'tags.invalidCursor' : 'tags.loadError')}</p>
          <a href={read.reviewHref} className="nx-btn-secondary">
            {t('tags.newest')}
          </a>
        </div>
      </div>
    );
  }
  const { summary, timeline, trending: trendingTerm, related: relatedTags, cursor } = read;
  const posts = timeline.items;

  return (
    <TagOwnerScope key={JSON.stringify([read.viewerId, tag])} viewerId={read.viewerId} tag={tag}>
      <div className="space-y-16">
        <header className="nx-card flex flex-wrap items-start justify-between gap-12 p-16">
          <div className="min-w-0">
            <h1 className="text-xl font-bold text-text">#{tag}</h1>
            <p className="mt-4 text-sm text-text-muted">{t('tags.lead', { tag })}</p>
            <p className="mt-4 text-xs text-text-muted">
              {t('tags.postCount', { count: summary.postCount })}
            </p>
            <p className="text-xs text-text-muted">{t('tags.countHint')}</p>
            {trendingTerm !== null ? (
              <p className="mt-8 inline-flex rounded-full bg-accent-subtle px-8 py-2 text-xs font-medium text-accent-text">
                {t('tags.trendingNow', { count: trendingTerm })}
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
            <p className="mt-8">
              <a
                href="/settings/followed-hashtags"
                className="nx-focusable rounded-sm text-xs text-accent-text hover:underline"
              >
                {t('tags.followed.title')}
              </a>
            </p>
          </div>
          <HashtagFollowButton
            key={JSON.stringify([read.viewerId, tag])}
            tag={tag}
            viewerId={read.viewerId}
            initialFollowing={summary.following}
          />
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

        {posts.length === 0 && !timeline.nextCursor ? (
          <div className="nx-card space-y-8 p-32 text-center text-sm text-text-muted">
            <p>{cursor ? t('tags.end', { tag }) : t('tags.empty', { tag })}</p>
            {cursor ? (
              <a href={tagPath(tag)} className="nx-btn-ghost">
                {t('tags.newest')}
              </a>
            ) : null}
          </div>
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
            ) : (
              <p className="nx-card p-24 text-center text-sm text-text-muted">
                {t('tags.emptyPage')}
              </p>
            )}
            {/*
            A page can be shorter than the limit — even empty — while `nextCursor` still points to more,
            because every post is gated after the fetch. So the link follows the cursor, not the count.
          */}
            <div className="flex flex-wrap justify-center gap-8 pb-32">
              {cursor ? (
                <a href={tagPath(tag)} className="nx-btn-ghost">
                  {t('tags.newest')}
                </a>
              ) : null}
              {timeline.nextCursor ? (
                <a
                  href={`${tagPath(tag)}?${new URLSearchParams({ cursor: timeline.nextCursor }).toString()}`}
                  className="nx-btn-secondary"
                >
                  {t('tags.showOlder')}
                </a>
              ) : (
                <p className="text-center text-sm text-text-muted">{t('tags.end', { tag })}</p>
              )}
            </div>
          </>
        )}
      </div>
    </TagOwnerScope>
  );
}
