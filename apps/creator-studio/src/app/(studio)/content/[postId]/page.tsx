import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { compactCount, exactCount, relativeTime, percent } from '@/lib/format';
import { PageHeader, StatTile } from '@/components/ui';
import type { PostView, ReactionState } from '@/lib/types';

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
 * Two reads: the post itself (for its engagement totals and metadata) and the reaction state (for the
 * per-type mix). Both go through the ordinary gated endpoints, so a post the caller may not see returns
 * the same 404 it would anywhere else — this screen has no privileged read path.
 *
 * The reaction mix is drawn as labelled bars rather than a pie: a bar with a number beside it is
 * readable without colour, which a pie is not (WCAG 1.4.1).
 */
export default async function PostInsightsPage({
  params,
}: {
  params: Promise<{ postId: string }>;
}) {
  const { postId } = await params;

  let post: PostView;
  try {
    post = await api<PostView>(`/api/v1/posts/${encodeURIComponent(postId)}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      notFound();
    }
    throw error;
  }

  // Reaction breakdown. Not fatal if it fails — the post's own totals still render.
  let reactions: ReactionState | null = null;
  try {
    reactions = await api<ReactionState>(`/api/v1/reactions/POST/${encodeURIComponent(postId)}`);
  } catch {
    reactions = null;
  }

  const breakdown = reactions?.breakdown ?? {};
  const entries = Object.entries(breakdown).sort((a, b) => b[1] - a[1]);
  const reactionTotal = reactions?.total ?? post.reactionCount;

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
        <p className="whitespace-pre-wrap break-words text-base text-text">
          {post.body || <span className="text-text-subtle">(media post, no caption)</span>}
        </p>
      </article>

      <div className="mb-24 grid grid-cols-2 gap-12 sm:grid-cols-4">
        <StatTile value={reactionTotal} label="Reactions" />
        <StatTile value={post.commentCount} label="Comments" />
        <StatTile value={post.shareCount} label="Shares" />
        <StatTile
          value={post.audience === 'PUBLIC' ? 'Public' : humanise(post.audience)}
          label="Audience"
        />
      </div>

      <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
        Reaction mix
      </h2>

      {entries.length === 0 ? (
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

      <p className="mt-24 text-xs text-text-subtle">
        Impression and reach analytics are not yet available — this product does not fabricate a
        view count it cannot measure. These figures are the real engagement the post received.
      </p>
    </>
  );
}
