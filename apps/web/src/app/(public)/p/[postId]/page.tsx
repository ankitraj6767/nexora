import { createHash } from 'node:crypto';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { brand } from '@nexora/design-tokens';
import { api, ApiError } from '@/lib/api';
import type { CaptionTrackView, MediaView, PostInsights, PostView, ProfileView } from '@/lib/types';
import { absoluteTime, audienceLabel, relativeTime } from '@/lib/format';
import { postByline } from '@/lib/byline';
import { postContextLine } from '@/lib/feelings';
import { removalReasonText } from '@/lib/community-removal';
import { getFeelings, getCommentEditWindow, getCommentGifConfig } from '@/lib/meta';
import { readViewerMetadata } from '@/lib/viewer-metadata';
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
import { LinkPreviewCard } from '@/app/_post/LinkPreviewCard';
import { Translatable } from '@/app/_post/Translatable';
import { CommentThread } from './CommentThread';
import {
  COMMENT_SORTS,
  postCommentSelection,
  readHeldComments,
  readInitialCommentPage,
} from './post-comment-read';
import { HeldComments } from './HeldComments';
import { PostOwnerActions } from './PostOwnerActions';
import { PublishedImageDescriptions } from './PublishedImageDescriptions';
import { confirmedOwnPostAuthor } from '@/lib/post-edit-receipt';
import { standaloneSnapshot } from '@/lib/standalone-audience';
import {
  confirmedImageDescription,
  imageDescription,
  postImageAttachment,
} from '@/lib/post-image-description';
import { PostEditContent, PostEditProjection } from './PostEditProjection';
import { postEditFields } from './post-edit-fields';
import { PostInsightsPanel } from './PostInsightsPanel';
import { CaptionsPanelBoundary } from './CaptionsPanelBoundary';
import { SaveButton } from './SaveButton';
import { TrackPostOpened } from '@/app/_analytics/TrackEvent';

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
  const [{ postId }, t] = await Promise.all([params, getT()]);

  // Private/friends-only content is never used for publication, and a denied signed-in viewer
  // must not receive content from the anonymous SEO projection in a not-found response.
  const { publicRecord: post } = await readViewerMetadata(
    (anonymous) => api<PostView>(`/api/v1/posts/${postId}`, { anonymous }),
    (record) => record.id,
  );
  if (post?.audience !== 'PUBLIC') {
    return { title: t('post.metaTitle'), robots: NOINDEX };
  }

  // Resolved through the shared helper so a page post's title says the page's name rather than
  // "undefined on Nexora" — which is what interpolating the optional field directly produces.
  const byline = postByline(post);
  const author = await publicAuthor(post);
  const description = describe(post.body) ?? describe(post.poll?.question);
  return publicMetadata({
    title: t('post.metaTitleBy', { name: byline.name, brand: brand.name }),
    ...(description ? { description } : {}),
    path: `/p/${post.id}`,
    type: 'article',
    indexable: postIndexable(post, author),
    publishedTime: post.createdAt,
    ...(post.editedAt ? { modifiedTime: post.editedAt } : {}),
  });
}

export default async function PostPage({
  params,
  searchParams,
}: {
  params: Promise<{ postId: string }>;
  searchParams: Promise<{ sort?: string }>;
}) {
  const { postId } = await params;
  const { sort: requestedSort } = await searchParams;
  const { sort, retryHref: retryCommentsHref } = postCommentSelection(postId, requestedSort);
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
  const body = post.body ?? '';
  if (anonymous && post.audience !== 'PUBLIC') {
    // Written out rather than inferred from the API's gate: brief §83's guarantee should not depend on a
    // second program staying correct.
    notFound();
  }

  /*
   * Comments, report reasons and (for strangers) the author's indexability, in parallel, each allowed to fail
   * independently. A comment thread that fails to load must not take the post down with it.
   */
  // The author's own processed videos, which can carry caption tracks.
  const ownVideos =
    post.isOwn && !anonymous
      ? (post.media ?? []).filter((item) => item.kind === 'VIDEO' && item.status === 'READY')
      : [];
  const [
    comments,
    reasons,
    author,
    feelings,
    insights,
    captionLists,
    held,
    commentEditWindow,
    gifConfig,
  ] = await Promise.all([
    readInitialCommentPage(postId, sort, COMMENT_PAGE_SIZE, anonymous).catch(() => null),
    anonymous ? Promise.resolve([]) : reportReasons(),
    anonymous ? publicAuthor(post) : Promise.resolve(null),
    // The edit dialog's feeling picker; only the author can open it.
    post.isOwn ? getFeelings() : Promise.resolve([]),
    // The author's own numbers. Anybody else is refused with a 404, and so is a failure here: the panel is
    // simply not drawn, and the post is unaffected.
    post.isOwn && !anonymous
      ? api<PostInsights>(`/api/v1/posts/${postId}/insights`).catch(() => null)
      : Promise.resolve(null),
    // Each video's tracks. A refusal (e.g. a page's post whose video another member uploaded) is null, and a
    // video nobody here can manage gets no caption controls at all.
    Promise.all(
      ownVideos.map((video) =>
        api<CaptionTrackView[]>(`/api/v1/media/${video.id}/captions`)
          .then((tracks) => ({ id: video.id, tracks }))
          .catch(() => ({ id: video.id, tracks: null })),
      ),
    ),
    readHeldComments(postId, post.isOwn, !anonymous),
    anonymous ? Promise.resolve(undefined) : getCommentEditWindow(),
    anonymous ? Promise.resolve(null) : getCommentGifConfig(),
  ]);
  const manageableVideos = captionLists.filter((video) => video.tracks !== null);
  // Post ownership alone is insufficient for page-authored media: only the uploader's own
  // authorized asset GET establishes that a description editor may be shown.
  const ownerId = viewer.kind === 'signed-in' ? viewer.me.userId : undefined;
  const editableImageIds =
    ownerId &&
    post.state === 'PUBLISHED' &&
    !post.communityRemoval &&
    confirmedOwnPostAuthor(post, ownerId, post.authorPage?.pageId)
      ? (
          await Promise.all(
            (post.media ?? []).map(async (image) => {
              const alt = imageDescription(image);
              if (alt === null || !postImageAttachment(post.media, image.id, alt)) return null;
              const own = await api<MediaView>(`/api/v1/media/${image.id}`, {
                expectedStatus: 200,
                rejectRedirect: true,
              }).catch(() => null);
              return confirmedImageDescription(own, image.id, alt) ? image.id : null;
            }),
          )
        ).filter((id): id is string => id !== null)
      : [];

  const byline = postByline(post);
  const contextLine = postContextLine(t, post);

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

  const owner =
    viewer.kind === 'signed-in' &&
    post.isOwn === true &&
    post.kind !== 'REPOST' &&
    Array.isArray(post.entities)
      ? viewer.me.userId
      : null;
  const ownerScope = owner
    ? createHash('sha256')
        .update(JSON.stringify([post.id, owner]))
        .digest('base64url')
    : null;
  function editContent(part: 'body' | 'context' | 'edited', children: ReactNode) {
    return owner ? <PostEditContent part={part}>{children}</PostEditContent> : children;
  }

  const content = (
    <div className="space-y-16">
      {structured ? <JsonLd data={structured} /> : null}
      {anonymous ? null : <TrackPostOpened postId={post.id} />}
      <article className="nx-card p-16">
        <header className="mb-12 flex items-start justify-between gap-8">
          <div className="flex min-w-0 items-center gap-8">
            {byline.href ? (
              <Link
                href={byline.href}
                className="nx-focusable rounded-full"
                tabIndex={-1}
                aria-hidden="true"
              >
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
                {editContent(
                  'edited',
                  post.editedAt ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span title={t('post.editedAt', { time: absoluteTime(post.editedAt) })}>
                        {t('post.edited')} {relativeTime(post.editedAt)}
                      </span>
                    </>
                  ) : null,
                )}
              </p>
            </div>
          </div>

          <span className="shrink-0 rounded-full bg-surface-sunken px-8 py-2 text-2xs font-medium text-text-muted">
            {post.communityRemoval
              ? t('post.removedByCommunityBadge')
              : post.archivedAt
                ? t('post.archivedBadge')
                : audienceLabel(post.audience)}
          </span>
        </header>

        {/* Author only (V1078): what happened to it, and why. */}
        {post.communityRemoval ? (
          <p className="mb-12 text-sm text-warning" role="status">
            {t('post.removedByCommunity', {
              reason: removalReasonText(t, post.communityRemoval.reason),
            })}
          </p>
        ) : null}

        {/* Offers nothing to an anonymous reader: the public shell provides no translation settings. */}
        {editContent(
          'body',
          body.trim() ? (
            <Translatable
              targetType="POST"
              targetId={post.id}
              language={post.language}
              sourceRevision={post.editedAt}
              automatic={!anonymous}
            >
              <PostBody body={body} entities={post.entities} linkTags={!anonymous} />
            </Translatable>
          ) : null,
        )}
        {post.poll ? <PollCard poll={post.poll} postId={post.id} interactive={!anonymous} /> : null}
        {ownerId && editableImageIds.length > 0 ? (
          <PublishedImageDescriptions
            key={`${ownerId}:${post.id}`}
            postId={post.id}
            viewerId={ownerId}
            authorPageId={post.authorPage?.pageId}
            media={post.media ?? []}
            editableIds={editableImageIds}
          />
        ) : (
          <PostMedia media={post.media} all={true} />
        )}
        {post.linkPreview ? <LinkPreviewCard preview={post.linkPreview} /> : null}
        {post.originalPost ? <SharedPostCard shared={post.originalPost} /> : null}

        {editContent(
          'context',
          contextLine ? <p className="mt-8 text-xs text-text-muted">{contextLine}</p> : null,
        )}

        <footer className="mt-16 border-t border-border pt-8">
          <div className="flex flex-wrap items-center gap-4">
            <PostActions post={post} interactive={!anonymous} showCommentLink={false} />

            {anonymous ? null : (
              <div className="ms-auto flex flex-wrap items-center justify-end gap-4">
                {viewer.kind === 'signed-in' && viewer.me.userId ? (
                  <SaveButton
                    key={`${viewer.me.userId}:${post.id}`}
                    postId={post.id}
                    viewerId={viewer.me.userId}
                    initialSaved={post.viewerBookmarked}
                  />
                ) : null}
                {post.isOwn ? (
                  viewer.kind === 'signed-in' && viewer.me.userId ? (
                    <>
                      {viewer.me.isSelf === true &&
                      standaloneSnapshot(post, postId, viewer.me.userId) ? (
                        <a
                          href={`/posts/${post.id}/audience`}
                          className="nx-btn-ghost px-12 text-xs"
                        >
                          {t('post.standaloneAudience.title')}
                        </a>
                      ) : null}
                      <PostOwnerActions
                        key={`${viewer.me.userId}:${post.id}`}
                        postId={post.id}
                        viewerId={viewer.me.userId}
                        authorPageId={post.authorPage?.pageId}
                        postState={post.state}
                        editedAt={post.editedAt}
                        body={body}
                        locationName={post.location?.name ?? post.locationName}
                        feeling={post.feeling}
                        feelings={feelings}
                        // A repost carries no words of its own to edit; a quote does.
                        editable={post.kind !== 'REPOST'}
                        archived={Boolean(post.archivedAt)}
                        removedByCommunity={Boolean(post.communityRemoval)}
                      />
                    </>
                  ) : null
                ) : (
                  // A disclosure so the report control is not a permanent button competing with the
                  // content, but is still one keystroke away.
                  <details className="relative">
                    <summary
                      className="nx-btn-ghost cursor-pointer list-none px-12 text-xs marker:content-none"
                      aria-label={t('post.moreActions')}
                    >
                      <span aria-hidden="true">···</span>
                    </summary>
                    <div className="absolute end-0 z-popover mt-4 w-56 rounded-lg border border-border bg-surface-raised p-4 shadow-lg">
                      {ownerId ? (
                        <ReportDialog
                          key={`${ownerId}:${post.id}`}
                          expectedViewerId={ownerId}
                          targetType="POST"
                          targetId={post.id}
                          targetLabel={t('post.reportTarget')}
                          sourceSurface="POST_DETAIL"
                          reasons={reasons}
                        />
                      ) : null}
                    </div>
                  </details>
                )}
              </div>
            )}
          </div>
        </footer>
      </article>

      {insights ? <PostInsightsPanel insights={insights} /> : null}

      {manageableVideos.length > 0 ? (
        <CaptionsPanelBoundary postId={post.id} videos={manageableVideos} />
      ) : null}

      {held === null ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{t('comments.held.loadError')}</p>
          <a href={retryCommentsHref} className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </a>
        </div>
      ) : held.length > 0 && ownerId ? (
        <HeldComments postId={post.id} viewerId={ownerId} comments={held} />
      ) : null}

      {comments === null ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{t('comments.loadError')}</p>
          {/* A same-URL retry must make a fresh document request rather than reuse route state. */}
          <a href={retryCommentsHref} className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </a>
        </div>
      ) : (
        <CommentThread
          key={JSON.stringify([post.id, viewer.kind === 'signed-in' ? viewer.me.userId : null])}
          postId={post.id}
          postLanguage={post.language}
          comments={comments.comments}
          nextCursor={comments.nextCursor}
          viewerId={ownerId}
          editWindowSeconds={commentEditWindow}
          gifConfig={gifConfig}
          reportOptions={reasons}
          sort={sort}
          sorts={COMMENT_SORTS}
          pageSize={COMMENT_PAGE_SIZE}
          // Pinning is the post author's, and the server refuses anybody else.
          canPin={post.isOwn && !anonymous}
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
  return ownerScope ? (
    <PostEditProjection key={ownerScope} server={{ postId: post.id, fields: postEditFields(post) }}>
      {content}
    </PostEditProjection>
  ) : (
    content
  );
}
