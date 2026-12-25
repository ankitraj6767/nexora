import type { Metadata } from 'next';
import Link from 'next/link';
import { api, apiOrForbidden } from '@/lib/api';
import { compactCount, relativeTime } from '@/lib/format';
import { PageHeader, EmptyState } from '@/components/ui';
import { Composer, type PublishablePage } from './Composer';
import { PostActions } from './PostActions';
import { EngagementPanel } from '@/components/EngagementPanel';
import type {
  CreatorDashboard,
  CreatorEngagementSeries,
  MetaConfig,
  OwnProfileView,
  PostView,
} from '@/lib/types';

export const metadata: Metadata = { title: 'Content' };

const AUDIENCE_LABEL: Record<string, string> = {
  PUBLIC: 'Public',
  FOLLOWERS: 'Followers',
  FRIENDS: 'Friends',
  CLOSE_FRIENDS: 'Close friends',
  PRIVATE: 'Only me',
  CUSTOM: 'Custom',
};

/**
 * The content library: compose a post, and see the ones already published with how each performed.
 *
 * The engagement numbers come straight off `PostView` — the same counts the API hands every reader —
 * so there is no separate analytics call and no risk of the two disagreeing. Posts held for a
 * community's approval are shown in their own section so an author can tell "under review" from "lost",
 * which is the honest distinction the API's `pendingApproval` flag exists to draw.
 */
export default async function ContentPage() {
  // The composer needs the server's real character limit to count against.
  const config = await api<MetaConfig>('/api/v1/meta/config', { anonymous: true });

  const posts = (await apiOrForbidden<PostView[]>('/api/v1/posts/mine?limit=30')) ?? [];
  const pending = (await apiOrForbidden<PostView[]>('/api/v1/posts/mine/pending?limit=25')) ?? [];

  /*
   * Which identities this creator can publish as.
   *
   * `apiOrForbidden` because the creator-insights permission is granted to CREATOR and BUSINESS accounts
   * only: a plain account reaching this screen gets 403 here and simply sees no identity selector, rather
   * than the whole content library failing over a control they would not have used.
   *
   * `canPublish` is the server's own conjunction of role and page state, so a page held as ANALYST and a
   * page still in draft are both excluded — the selector offers exactly what would succeed.
   */
  const dashboard = await apiOrForbidden<CreatorDashboard>('/api/v1/creators/me/dashboard?days=1');
  const publishable: PublishablePage[] = (dashboard?.pages ?? [])
    .filter((page) => page.canPublish)
    .map((page) => ({ pageId: page.pageId, name: page.name }));
  /*
   * Whether to offer the scheduler. The server's own answer for this principal (`posts:schedule:write:own`),
   * so a plain account is never shown a control that would be refused. Absent counts as not allowed.
   */
  const me = await api<OwnProfileView>('/api/v1/users/me');
  const canSchedule = me.canSchedulePosts === true;

  // Daily engagement across these posts, counted on the day it happened. Absent (403) for a personal account.
  const engagementSeries = await apiOrForbidden<CreatorEngagementSeries>(
    '/api/v1/creators/me/engagement/series?days=30',
  );

  return (
    <>
      <PageHeader
        title="Content"
        description={
          canSchedule
            ? 'Publish or schedule a post, and review how your recent posts did.'
            : 'Publish a post, and review how your recent posts did.'
        }
        action={
          <div className="flex flex-wrap gap-8">
            <Link href="/content/scheduled" className="nx-btn-secondary">
              Scheduled posts
            </Link>
            <Link href="/content/archive" prefetch={false} className="nx-btn-secondary">
              Archived posts
            </Link>
          </div>
        }
      />

      <Composer
        maxChars={config.postBodyMaxChars}
        pages={publishable}
        canSchedule={canSchedule}
        maxMedia={config.mediaPerPostMax}
      />

      {pending.length > 0 ? (
        <section className="mb-24">
          <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
            Awaiting approval
          </h2>
          <div className="space-y-12">
            {pending.map((post) => (
              <PostRow key={post.id} post={post} pending />
            ))}
          </div>
        </section>
      ) : null}

      {engagementSeries ? <EngagementPanel series={engagementSeries} compact /> : null}

      <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
        Your posts
      </h2>

      {posts.length === 0 ? (
        <EmptyState
          title="No posts yet"
          body="Once you publish a post it appears here with its reactions, comments and shares."
        />
      ) : (
        <div className="space-y-12">
          {posts.map((post) => (
            <PostRow key={post.id} post={post} />
          ))}
        </div>
      )}
    </>
  );
}

/** One post in the library. Server component; the delete affordance is the only interactive piece. */
function PostRow({ post, pending = false }: { post: PostView; pending?: boolean }) {
  return (
    <article className="nx-card p-16">
      <div className="mb-8 flex items-center gap-8 text-xs text-text-subtle">
        {/*
          Which identity published it. Shown on page posts only — on a post by the account itself it would
          be the creator's own name on every row of their own library, which is noise.

          It matters here more than anywhere else in the product: `/posts/mine` is keyed on the account, so
          a creator's library mixes their personal posts and their pages' posts in one list, and without
          this the two are indistinguishable.
        */}
        {post.authorPage ? (
          <>
            <Link
              href={`/pages/${post.authorPage.pageId}`}
              className="nx-focusable rounded-sm font-medium text-text hover:underline"
            >
              {post.authorPage.name}
            </Link>
            <span aria-hidden>·</span>
          </>
        ) : null}
        <span>{relativeTime(post.createdAt)}</span>
        <span aria-hidden>·</span>
        <span>{AUDIENCE_LABEL[post.audience] ?? post.audience}</span>
        {post.editedAt ? (
          <>
            <span aria-hidden>·</span>
            <span>edited</span>
          </>
        ) : null}
        {pending ? <span className="nx-pill-warning ml-auto">Under review</span> : null}
      </div>

      {/* Plain text. The server stores the body without markup and returns offset spans for entities;
          the studio renders text and does not attempt to re-link them, which is correct — an
          unresolved mention must never be rendered as a link. */}
      <p className="whitespace-pre-wrap break-words text-base text-text">
        {post.body || <span className="text-text-subtle">(media post, no caption)</span>}
      </p>

      <div className="mt-12 flex items-center gap-16 text-sm text-text-muted">
        <span title="Reactions">
          <span className="nx-num font-medium text-text">{compactCount(post.reactionCount)}</span>{' '}
          reactions
        </span>
        <span title="Comments">
          <span className="nx-num font-medium text-text">{compactCount(post.commentCount)}</span>{' '}
          comments
        </span>
        <span title="Shares">
          <span className="nx-num font-medium text-text">{compactCount(post.shareCount)}</span>{' '}
          shares
        </span>

        {!pending ? (
          <div className="ml-auto flex items-center gap-8">
            <Link href={`/content/${post.id}`} className="nx-btn-ghost px-8 text-xs">
              Insights
            </Link>
            <PostActions postId={post.id} />
          </div>
        ) : null}
      </div>
    </article>
  );
}
