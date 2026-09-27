import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import type { PostView, SearchResults, Trending } from '@/lib/types';
import { normaliseTag, tagPath } from '@/lib/hashtags';
import { getT } from '@/i18n/server';
import { PostCard } from '../../PostCard';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ tag: string }>;
}): Promise<Metadata> {
  const { tag } = await params;
  const normalised = normaliseTag(decodeURIComponent(tag));
  // Inside `(app)`, so noindex is inherited; the title is only the tag the reader asked for.
  return { title: normalised ? `#${normalised}` : 'Tag' };
}

/**
 * One hashtag: the posts that use it, in search order, with its trending context and related tags.
 *
 * <h2>Where the posts come from</h2>
 * There is no "posts by tag" endpoint, so this uses post search for `#tag` (`GET /search/posts`), which matches
 * the tag and — the important part — gates every candidate against the viewer, pre-filtering private audiences.
 * A search hit carries only an id and a snippet, so each post is then read through `GET /posts/{id}`, which
 * re-applies the post's own gate; a hit that no longer resolves (deleted since indexing) is dropped rather than
 * shown as a husk. That is up to 20 small reads, in parallel, bounded by the page size.
 *
 * Community posts are not in the search index at all (a container-gate decision on the server), so a tag page
 * shows public-network posts only. Said in the lead line rather than implied by an absence.
 *
 * <h2>Trending and related</h2>
 * Trending is shown only when this tag is actually in the current trending set — "trending" is a claim, and the
 * server decides it. Related tags are the hashtag search's prefix matches for this tag, minus the tag itself.
 */
const LIMIT = 20;

export default async function TagPage({ params }: { params: Promise<{ tag: string }> }) {
  const { tag: raw } = await params;
  const tag = normaliseTag(decodeURIComponent(raw));
  if (!tag) {
    notFound();
  }
  const t = await getT();

  const [hits, trending, related] = await Promise.all([
    api<SearchResults>(
      `/api/v1/search/posts?q=${encodeURIComponent(`#${tag}`)}&limit=${LIMIT}`,
    ).catch(() => null),
    api<Trending>('/api/v1/search/trending?limit=20').catch(() => null),
    Array.from(tag).length >= 2
      ? api<SearchResults>(`/api/v1/search/hashtags?q=${encodeURIComponent(tag)}&limit=8`).catch(
          () => null,
        )
      : Promise.resolve(null),
  ]);

  const posts =
    hits === null
      ? null
      : (
          await Promise.all(
            hits.results
              .filter((hit) => hit.type === 'POST')
              .map((hit) => api<PostView>(`/api/v1/posts/${hit.id}`).catch(() => null)),
          )
        ).filter((post): post is PostView => post !== null);

  const trendingTerm = trending?.terms.find((term) => normaliseTag(term.term) === tag);
  const relatedTags = (related?.results ?? [])
    .map((hit) => normaliseTag(hit.title))
    .filter((value): value is string => value !== null && value !== tag);

  return (
    <div className="space-y-16">
      <header className="nx-card p-16">
        <h1 className="text-xl font-bold text-text">#{tag}</h1>
        <p className="mt-4 text-sm text-text-muted">{t('tags.lead', { tag })}</p>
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
      ) : posts.length === 0 ? (
        <p className="nx-card p-32 text-center text-sm text-text-muted">
          {t('tags.empty', { tag })}
        </p>
      ) : (
        <ul className="space-y-16">
          {posts.map((post) => (
            <li key={post.id}>
              <PostCard post={post} />
            </li>
          ))}
        </ul>
      )}

      {hits?.hasMore ? (
        <p className="pb-24 text-center text-xs text-text-subtle">{t('search.moreExist')}</p>
      ) : null}
    </div>
  );
}
