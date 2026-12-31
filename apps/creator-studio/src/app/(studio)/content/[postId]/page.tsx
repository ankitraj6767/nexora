import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { compactCount, exactCount, relativeTime, percent, shortDateTime } from '@/lib/format';
import { AccessNotice, ErrorNote, PageHeader, StatTile } from '@/components/ui';
import { checkedPost, checkedInsights, checkedReactions, postIdentity } from './insights-receipt';
import type { PostInsights, ReactionState } from '@/lib/types';
import { PostComments } from './PostComments';
import { PollCard } from '../PollCard';
import { PostMediaPreview } from '@/components/PostMediaPreview';
import { captionForPost } from './published-caption-read';
import { PublishedCaptionEditor } from './PublishedCaptionEditor';

export const metadata: Metadata = { title: 'Post insights' };

/** Turns a reaction key like CLOSE_FRIENDS or "love" into a readable label. */
function humanise(key: string): string {
  return key
    .toLowerCase()
    .split(/[_\s]+/)
    .map((part) => (part.length > 0 ? part.charAt(0).toUpperCase() + part.slice(1) : part))
    .join(' ');
}

/**
 * Insights for one post.
 *
 * Three reads: the post itself (for its body and metadata), `GET /posts/{id}/insights` (the author's
 * figures), and the reaction state (for the per-type mix, which the insights route deliberately leaves to
 * `/reactions`). None is a privileged read path: the post and the insights both answer `404` to anybody who
 * may not see them, so a post that is not the caller's renders the same not-found page it would anywhere
 * else.
 *
 * The reaction mix is drawn as labelled bars rather than a pie: a bar with a number beside it is
 * readable without colour, which a pie is not (WCAG 1.4.1).
 */
export default async function PostInsightsPage({
  params,
  searchParams,
}: {
  params: Promise<{ postId: string }>;
  searchParams: Promise<{ comments?: string | string[]; commentSort?: string | string[] }>;
}) {
  const { postId } = await params;
  const { comments: commentsCursor, commentSort } = await searchParams;
  if (!postIdentity(postId)) notFound();
  const encoded = encodeURIComponent(postId);
  const read = { expectedStatus: 200, cache: 'no-store' as const };

  let post: ReturnType<typeof checkedPost>;
  let rawPost: unknown;
  try {
    rawPost = await api<unknown>(`/api/v1/posts/${encoded}`, read);
    post = checkedPost(rawPost, postId);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      notFound();
    }
    throw error;
  }

  if (!post)
    return (
      <>
        <PageHeader title="Post insights" />
        <ErrorNote message="The post could not be confirmed. No insights or comment controls are shown." />
      </>
    );
  /*
   * The author's figures. `404 POST_NOT_FOUND` is what a reader who is neither the author nor a role holder
   * on the publishing page gets — the post may be visible to them, its insights are not — so it is treated
   * exactly like the post read above. A `403` (the account lacks `posts:insights:read:own`) degrades to a
   * permission notice for this panel rather than failing the screen.
   */
  let insights: PostInsights | null = null;
  let insightDenied = false;
  try {
    insights = checkedInsights(
      await api<unknown>(`/api/v1/posts/${encoded}/insights`, read),
      postId,
    );
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 404) notFound();
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) insightDenied = true;
      else throw error;
    } else throw error;
  }

  // Reaction breakdown. Not fatal if it fails — the totals still render.
  let reactions: ReactionState | null = null;
  try {
    reactions = checkedReactions(await api<unknown>(`/api/v1/reactions/POST/${encoded}`, read));
  } catch {
    reactions = null;
  }

  const caption = await captionForPost(rawPost, postId);
  const breakdown = reactions?.breakdown ?? {};
  const entries = Object.entries(breakdown).sort((a, b) => b[1] - a[1]);
  const reactionTotal = reactions?.total ?? 0;
  const audienceLabel = post.audience === 'PUBLIC' ? 'Public' : humanise(post.audience);

  return (
    <>
      <PageHeader
        title="Post insights"
        description={`Posted ${relativeTime(post.createdAt)}`}
        action={
          <Link href="/content" className="nx-btn-secondary">
            Back to content
          </Link>
        }
      />

      <article className="nx-card mb-24 p-16">
        {caption ? (
          <PublishedCaptionEditor key={caption.authorId + ':' + caption.postId} initial={caption} />
        ) : (
          <p className="whitespace-pre-wrap break-words text-base text-text">
            {post.body ?? <span className="text-text-subtle">(no caption)</span>}
          </p>
        )}
        {post.poll ? <PollCard poll={post.poll} /> : null}
        {post.placeLabel ? (
          <p className="mt-8 break-words text-sm text-text-muted">{post.placeLabel}</p>
        ) : null}
        <p className="mt-8 text-sm text-text-muted">{post.privacyLabel}</p>
        <PostMediaPreview media={post.attachments} />
      </article>

      {insights ? (
        <section aria-labelledby="post-totals" className="mb-24">
          <h2
            id="post-totals"
            className="mb-4 text-sm font-semibold uppercase tracking-wide text-text-muted"
          >
            Totals since publication
          </h2>
          <p className="mb-12 text-xs text-text-subtle">
            As of <time dateTime={insights.asOf}>{shortDateTime(insights.asOf)}</time>
          </p>
          <div className="grid grid-cols-2 gap-12 sm:grid-cols-3">
            <StatTile value={insights.impressions} label="Impressions" />
            <StatTile value={insights.uniqueViewers} label="Unique viewers" hint="Estimated" />
            <StatTile value={insights.reactions} label="Reactions" />
            <StatTile value={insights.comments} label="Comments" />
            <StatTile
              value={insights.shares}
              label="Shares"
              hint={
                // The counter and the live count can drift; say so rather than show two numbers that
                // silently disagree.
                insights.reposts + insights.quotes !== insights.shares
                  ? `${exactCount(insights.reposts + insights.quotes)} counted now`
                  : undefined
              }
            />
            <StatTile value={insights.reposts} label="Reposts" />
            <StatTile value={insights.quotes} label="Quotes" />
            <StatTile value={audienceLabel} label="Audience" />
          </div>
        </section>
      ) : (
        <div className="mb-24">
          {insightDenied ? (
            <AccessNotice what="this post's insights" />
          ) : (
            <ErrorNote message="The post analytics could not be confirmed." />
          )}
        </div>
      )}

      <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
        Reaction mix
      </h2>
      {reactions === null ? (
        <ErrorNote message="The reaction breakdown could not be confirmed." />
      ) : entries.length === 0 ? (
        <p className="text-sm text-text-muted">No reactions on this post yet.</p>
      ) : (
        <ul className="space-y-8">
          {entries.map(([key, count]) => {
            const fraction = reactionTotal > 0 ? count / reactionTotal : 0;
            return (
              <li key={key} className="flex items-center gap-12">
                <span className="w-32 shrink-0 text-sm text-text">{humanise(key)}</span>
                <div
                  className="h-8 flex-1 overflow-hidden rounded-full bg-surface-sunken"
                  role="img"
                  aria-label={`${humanise(key)}: ${exactCount(count)} (${percent(fraction)})`}
                >
                  <div
                    className="h-full rounded-full bg-accent"
                    style={{ width: `${Math.max(2, fraction * 100)}%` }}
                  />
                </div>
                <span className="nx-num w-40 shrink-0 text-right text-sm text-text-muted">
                  {compactCount(count)}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {insights ? (
        <p className="mt-24 text-xs text-text-subtle">
          An impression is the post being shown to someone other than its author, counted at most
          once per person every seven days; it can lag by about a minute. Unique viewers is an
          estimate, within a few percent at large counts, and never identifies anyone. Posts
          published before impression counting started under-report both.
        </p>
      ) : null}

      <PostComments postId={postId} cursor={commentsCursor} sort={commentSort} />
    </>
  );
}
