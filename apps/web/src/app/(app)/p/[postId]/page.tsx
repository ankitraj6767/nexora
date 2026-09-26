import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { brand } from '@nexora/design-tokens';
import { api, ApiError } from '@/lib/api';
import type { CommentView, PostView } from '@/lib/types';
import { absoluteTime, audienceLabel, compactCount, relativeTime } from '@/lib/format';
import { postByline } from '@/lib/byline';
import { Avatar } from '../../Avatar';
import { PostBody } from '../../PostBody';
import { PostMedia } from '../../PostMedia';
import { CommentThread } from './CommentThread';
import { PostOwnerActions } from './PostOwnerActions';
import { SaveButton } from './SaveButton';
import { ReportDialog } from '../../ReportDialog';
import { reportReasons } from '../../report-actions';

/**
 * A single post, with its comments.
 *
 * <h2>This route was linked before it existed</h2>
 * `PostCard` points its comment affordance here and the notification tray renders a "View" link here.
 * Both 404'd. Along with `/u/[handle]` it is the reason those two screens came before anything new.
 *
 * <h2>Not wrapped in PostCard</h2>
 * `PostCard` is built for a scrolling list: it truncates nothing but it does carry a Hide control and no
 * delete, because a delete button in a feed is a mis-tap waiting to happen. The detail view is the
 * opposite — it is where destructive and rarely-used controls belong, and it has room for the full
 * audience and edit history. So the two render the same data differently on purpose rather than sharing
 * a component that would need a `variant` prop to disagree with itself.
 */

const COMMENT_PAGE_SIZE = 50;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ postId: string }>;
}): Promise<Metadata> {
  const { postId } = await params;

  try {
    const post = await api<PostView>(`/api/v1/posts/${postId}`);

    /*
     * Only a PUBLIC post gets indexable metadata. Everything else is explicitly noindex.
     *
     * This route is reachable without a session — a shared link to a public post must open — so a
     * crawler can arrive here. Reaching it as an anonymous viewer already means the post is public,
     * because the gate would otherwise 404. But the check is written out rather than inferred: brief
     * §83 requires that private content never leaks through SEO, and relying on "the gate would have
     * stopped us" makes that guarantee depend on a second file staying correct.
     */
    const isPublic = post.audience === 'PUBLIC';

    // Resolved through the shared helper so a page post's title says the page's name rather than
    // "undefined on Nexora" — which is what interpolating the optional field directly produces.
    const byline = postByline(post);

    return {
      title: `${byline.name} on ${brand.name}`,
      ...(isPublic
        ? {
            // Truncated for a link preview rather than shipping 5000 characters into a meta tag.
            description: post.body.slice(0, 200),
            openGraph: {
              title: byline.secondary ? `${byline.name} (${byline.secondary})` : byline.name,
              description: post.body.slice(0, 200),
              type: 'article',
            },
          }
        : { robots: { index: false, follow: false } }),
    };
  } catch {
    return { title: 'Post', robots: { index: false, follow: false } };
  }
}

export default async function PostPage({ params }: { params: Promise<{ postId: string }> }) {
  const { postId } = await params;

  let post: PostView;
  try {
    post = await api<PostView>(`/api/v1/posts/${postId}`);
  } catch (caught) {
    if (caught instanceof ApiError && caught.status === 404) {
      // A post that never existed, was deleted, was removed by moderation, or is simply not visible to
      // this viewer. All four are one status by design, so this page does not try to distinguish them.
      notFound();
    }
    throw caught;
  }

  /*
   * Comments and report reasons in parallel, both allowed to fail independently.
   *
   * A comment thread that fails to load must not take the post down with it — the post is the thing the
   * reader came for, and the two are separate reads on the server as well.
   */
  const [comments, reasons] = await Promise.all([
    api<CommentView[]>(`/api/v1/posts/${postId}/comments?limit=${COMMENT_PAGE_SIZE}`).catch(
      () => null,
    ),
    post.isOwn ? Promise.resolve([]) : reportReasons(),
  ]);

  const byline = postByline(post);

  return (
    <div className="space-y-16">
      <article className="nx-card p-16">
        <header className="mb-12 flex items-start justify-between gap-8">
          <div className="flex min-w-0 items-center gap-8">
            {byline.href ? (
              <Link href={byline.href} className="nx-focusable rounded-full">
                <Avatar displayName={byline.name} size="md" />
              </Link>
            ) : (
              <Avatar displayName={byline.name} size="md" />
            )}

            <div className="min-w-0">
              {byline.href ? (
                <Link
                  href={byline.href}
                  className="nx-focusable block truncate rounded-sm text-sm font-semibold text-text hover:underline"
                >
                  {byline.name}
                  {byline.verified ? (
                    <span className="ml-4 text-accent">
                      <span aria-hidden="true">✓</span>
                      <span className="sr-only">Verified page</span>
                    </span>
                  ) : null}
                </Link>
              ) : (
                <span className="block truncate text-sm font-semibold text-text">
                  {byline.name}
                </span>
              )}
              <p className="flex flex-wrap items-center gap-6 text-xs text-text-muted">
                {byline.secondary ? <span className="truncate">{byline.secondary}</span> : null}
                {byline.isPage ? <span className="truncate">· Page</span> : null}
                <span aria-hidden="true">·</span>
                <time dateTime={post.createdAt} title={absoluteTime(post.createdAt)}>
                  {/* The full timestamp on a detail page, not the compact one. There is room, and the
                      exact moment is more useful here than in a scrolling list. */}
                  {absoluteTime(post.createdAt)}
                </time>
                {post.editedAt ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span title={`Edited ${absoluteTime(post.editedAt)}`}>
                      edited {relativeTime(post.editedAt)}
                    </span>
                  </>
                ) : null}
              </p>
            </div>
          </div>

          <span className="shrink-0 rounded-full bg-surface-sunken px-8 py-2 text-2xs font-medium text-text-muted">
            {audienceLabel(post.audience)}
          </span>
        </header>

        <PostBody body={post.body} entities={post.entities} />
        <PostMedia media={post.media} all={true} />

        {post.locationName || post.feeling ? (
          <p className="mt-8 text-xs text-text-muted">
            {[post.feeling, post.locationName].filter(Boolean).join(' · ')}
          </p>
        ) : null}

        <footer className="mt-16 flex flex-wrap items-center gap-16 border-t border-border pt-12 text-sm text-text-muted">
          {/*
            Counts as text, not buttons. The reaction control lives in the feed card; duplicating an
            interactive toggle here would mean two components owning one optimistic state, and they
            would disagree after a failed request. Reacting from the feed is the path that exists.
          */}
          <span>
            <span className="font-semibold text-text">{compactCount(post.reactionCount)}</span>{' '}
            {post.reactionCount === 1 ? 'reaction' : 'reactions'}
          </span>
          <span>
            <span className="font-semibold text-text">{compactCount(post.commentCount)}</span>{' '}
            {post.commentCount === 1 ? 'comment' : 'comments'}
          </span>

          <div className="ml-auto flex items-center gap-4">
            <SaveButton postId={post.id} />
            {post.isOwn ? (
              <PostOwnerActions postId={post.id} />
            ) : (
              // A disclosure so the report control is not a permanent button competing with the
              // content, but is still one keystroke away.
              <details className="relative">
                <summary
                  className="nx-btn-ghost cursor-pointer list-none px-12 text-xs marker:content-none"
                  aria-label="More actions for this post"
                >
                  <span aria-hidden="true">···</span>
                </summary>
                <div className="absolute right-0 z-popover mt-4 w-56 rounded-lg border border-border bg-surface-raised p-4 shadow-lg">
                  <ReportDialog
                    targetType="POST"
                    targetId={post.id}
                    targetLabel="this post"
                    sourceSurface="POST_DETAIL"
                    reasons={reasons}
                  />
                </div>
              </details>
            )}
          </div>
        </footer>
      </article>

      {comments === null ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">We could not load the comments.</p>
          <Link href={`/p/${postId}`} className="nx-btn-secondary mt-16">
            Try again
          </Link>
        </div>
      ) : (
        <CommentThread
          postId={post.id}
          comments={comments}
          // The server's own answer about this viewer and this post, covering the author's comment
          // controls, blocks and account standing. Guessing from the audience would get it wrong.
          canComment={post.canReply}
          closedReason={
            post.canReply ? undefined : 'The author has limited who can comment on this post.'
          }
        />
      )}
    </div>
  );
}
