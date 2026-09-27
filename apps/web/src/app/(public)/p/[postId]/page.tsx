import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { brand } from '@nexora/design-tokens';
import { api, ApiError } from '@/lib/api';
import type { CommentView, PostView, ProfileView } from '@/lib/types';
import { absoluteTime, audienceLabel, relativeTime } from '@/lib/format';
import { postByline } from '@/lib/byline';
import { getViewer } from '@/lib/viewer';
import { NOINDEX, absoluteUrl, describe, postIndexable, publicMetadata } from '@/lib/seo';
import { getT } from '@/i18n/server';
import { JsonLd } from '@/app/JsonLd';
import { Avatar } from '@/app/(app)/Avatar';
import { PostBody } from '@/app/(app)/PostBody';
import { PostMedia } from '@/app/(app)/PostMedia';
import { ReportDialog } from '@/app/(app)/ReportDialog';
import { reportReasons } from '@/app/(app)/report-actions';
import { PostActions } from '@/app/_post/PostActions';
import { PollCard } from '@/app/_post/PollCard';
import { SharedPostCard } from '@/app/_post/SharedPostCard';
import { CommentThread } from './CommentThread';
import { PostOwnerActions } from './PostOwnerActions';
import { SaveButton } from './SaveButton';

/**
 * A single post, with its comments.
 *
 * <h2>Public, and signed-in</h2>
 * This is the page a shared link opens, so it renders for anonymous readers inside the public shell (see
 * `(public)/layout.tsx`). An anonymous read is made with no credentials, the API 404s anything not public, and
 * this page additionally refuses to draw a non-PUBLIC post for a stranger even if one were returned. The
 * controls that need an account — reacting, commenting, saving, reporting — are replaced by one sign-in link
 * rather than rendered and left to fail.
 *
 * <h2>Not wrapped in PostCard</h2>
 * `PostCard` is built for a scrolling list: it carries a Hide control and no delete, because a delete button in
 * a feed is a mis-tap waiting to happen. The detail view is the opposite — it is where destructive and
 * rarely-used controls belong, and it has room for the full audience and edit history. The reaction and share
 * controls, which *are* the same in both, are one shared component (`_post/PostActions`), so the two can no
 * longer disagree about a reaction after a failed request.
 */

const COMMENT_PAGE_SIZE = 50;

/** The author's profile as a stranger sees it, for the indexability decision. */
async function publicAuthor(post: PostView): Promise<ProfileView | null> {
  if (!post.authorHandle) {
    return null;
  }
  return api<ProfileView>(`/api/v1/users/${encodeURIComponent(post.authorHandle)}`, {
    anonymous: true,
  }).catch(() => null);
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ postId: string }>;
}): Promise<Metadata> {
  const { postId } = await params;

  /*
   * Built from an anonymous read, never the viewer's session — see the note on the profile page. A FRIENDS post
   * opened by a friend therefore gets a neutral, noindex title and no description: its text never reaches a
   * `<meta>` tag, where a link preview or a crawler cache would republish it.
   */
  const post = await api<PostView>(`/api/v1/posts/${postId}`, { anonymous: true }).catch(
    () => null,
  );
  if (!post || post.audience !== 'PUBLIC') {
    return { title: 'Post', robots: NOINDEX };
  }

  // Resolved through the shared helper so a page post's title says the page's name rather than
  // "undefined on Nexora" — which is what interpolating the optional field directly produces.
  const byline = postByline(post);
  const author = await publicAuthor(post);
  const description = describe(post.body) ?? describe(post.poll?.question);
  return publicMetadata({
    title: `${byline.name} on ${brand.name}`,
    ...(description ? { description } : {}),
    path: `/p/${post.id}`,
    type: 'article',
    indexable: postIndexable(post, author),
    publishedTime: post.createdAt,
    ...(post.editedAt ? { modifiedTime: post.editedAt } : {}),
  });
}

export default async function PostPage({ params }: { params: Promise<{ postId: string }> }) {
  const { postId } = await params;
  const [viewer, t] = await Promise.all([getViewer(), getT()]);
  const anonymous = viewer.kind !== 'signed-in';

  let post: PostView;
  try {
    post = await api<PostView>(`/api/v1/posts/${postId}`, { anonymous });
  } catch (caught) {
    if (caught instanceof ApiError && caught.status === 404) {
      // A post that never existed, was deleted, was removed by moderation, or is simply not visible to
      // this viewer. All four are one status by design, so this page does not try to distinguish them.
      notFound();
    }
    throw caught;
  }
  if (anonymous && post.audience !== 'PUBLIC') {
    // Written out rather than inferred from the API's gate: brief §83's guarantee should not depend on a
    // second program staying correct.
    notFound();
  }

  /*
   * Comments, report reasons and (for strangers) the author's indexability, in parallel, each allowed to fail
   * independently. A comment thread that fails to load must not take the post down with it.
   */
  const [comments, reasons, author] = await Promise.all([
    api<CommentView[]>(`/api/v1/posts/${postId}/comments?limit=${COMMENT_PAGE_SIZE}`, {
      anonymous,
    }).catch(() => null),
    post.isOwn || anonymous ? Promise.resolve([]) : reportReasons(),
    anonymous ? publicAuthor(post) : Promise.resolve(null),
  ]);

  const byline = postByline(post);

  /*
   * Structured data: only for a stranger's render of an indexable post, so it can only ever contain what the
   * public read returned. A community post is a forum post; anything else is a social media posting.
   */
  const structured =
    anonymous && postIndexable(post, author)
      ? {
          '@context': 'https://schema.org',
          '@type': post.communityId ? 'DiscussionForumPosting' : 'SocialMediaPosting',
          '@id': absoluteUrl(`/p/${post.id}`),
          url: absoluteUrl(`/p/${post.id}`),
          datePublished: post.createdAt,
          ...(post.editedAt ? { dateModified: post.editedAt } : {}),
          ...(post.body ? { articleBody: post.body, headline: describe(post.body, 110) } : {}),
          author: byline.href
            ? {
                '@type': byline.isPage ? 'Organization' : 'Person',
                name: byline.name,
                url: absoluteUrl(byline.href),
              }
            : { '@type': 'Person', name: byline.name },
          interactionStatistic: [
            {
              '@type': 'InteractionCounter',
              interactionType: 'https://schema.org/LikeAction',
              userInteractionCount: post.reactionCount,
            },
            {
              '@type': 'InteractionCounter',
              interactionType: 'https://schema.org/CommentAction',
              userInteractionCount: post.commentCount,
            },
          ],
        }
      : null;

  return (
    <div className="space-y-16">
      {structured ? <JsonLd data={structured} /> : null}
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
                    <span className="ms-4 text-accent">
                      <span aria-hidden="true">✓</span>
                      <span className="sr-only">{t('common.verifiedPage')}</span>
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
                {byline.isPage ? <span className="truncate">· {t('post.page')}</span> : null}
                <span aria-hidden="true">·</span>
                <time dateTime={post.createdAt} title={absoluteTime(post.createdAt)}>
                  {/* The full timestamp on a detail page, not the compact one. There is room, and the
                      exact moment is more useful here than in a scrolling list. */}
                  {absoluteTime(post.createdAt)}
                </time>
                {post.editedAt ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span title={t('post.editedAt', { time: absoluteTime(post.editedAt) })}>
                      {t('post.edited')} {relativeTime(post.editedAt)}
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

        <PostBody body={post.body} entities={post.entities} linkTags={!anonymous} />
        {post.poll ? <PollCard poll={post.poll} /> : null}
        <PostMedia media={post.media} all={true} />
        {post.originalPost ? <SharedPostCard shared={post.originalPost} /> : null}

        {post.locationName || post.feeling ? (
          <p className="mt-8 text-xs text-text-muted">
            {[post.feeling, post.locationName].filter(Boolean).join(' · ')}
          </p>
        ) : null}

        <footer className="mt-16 border-t border-border pt-8">
          <div className="flex flex-wrap items-center gap-4">
            <PostActions post={post} interactive={!anonymous} showCommentLink={false} />

            {anonymous ? null : (
              <div className="ms-auto flex items-center gap-4">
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
                    <div className="absolute end-0 z-popover mt-4 w-56 rounded-lg border border-border bg-surface-raised p-4 shadow-lg">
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
            )}
          </div>
        </footer>
      </article>

      {comments === null ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{t('comments.loadError')}</p>
          <Link href={`/p/${postId}`} className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : (
        <CommentThread
          postId={post.id}
          comments={comments}
          interactive={!anonymous}
          // The server's own answer about this viewer and this post, covering the author's comment
          // controls, blocks and account standing. Guessing from the audience would get it wrong.
          canComment={!anonymous && post.canReply}
          closedReason={
            anonymous ? (
              <Link
                href="/login"
                className="nx-focusable rounded-sm text-accent-text hover:underline"
              >
                {t('public.signInToComment')}
              </Link>
            ) : post.canReply ? undefined : (
              t('comments.closed')
            )
          }
        />
      )}
    </div>
  );
}
