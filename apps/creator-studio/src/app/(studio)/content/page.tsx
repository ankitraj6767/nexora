import type { Metadata } from 'next';
import Link from 'next/link';
import { api, apiOrForbidden } from '@/lib/api';
import { PageHeader, EmptyState, ErrorNote, AccessNotice } from '@/components/ui';
import { readOwnContent, type OwnContentRow } from './own-post-list';
import { Composer, type PublishablePage } from './Composer';
import { CreatorPostRow } from './PostRow';
import { relativeTime } from '@/lib/format';
import { EngagementPanel } from '@/components/EngagementPanel';
import { readEngagementSeries } from '@/lib/engagement-receipt';
import type { CreatorDashboard, MetaConfig, OwnProfileView } from '@/lib/types';

export const metadata: Metadata = { title: 'Content' };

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

  const me = await api<OwnProfileView>('/api/v1/users/me', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  const [publishedRead, pendingRead] = await Promise.all([
    readOwnContent(me.userId, false),
    readOwnContent(me.userId, true),
  ]);
  const posts = publishedRead.status === 'ready' ? publishedRead.rows : null;
  const pending = pendingRead.status === 'ready' ? pendingRead.rows : null;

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
  const canSchedule = me.canSchedulePosts === true;

  // Daily engagement across these posts, counted on the day it happened. Absent (403) for a personal account.
  const engagement = await readEngagementSeries();
  const engagementSeries = engagement.status === 'ready' ? engagement.series : null;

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

      {pending === null ? (
        <section className="mb-24">
          <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
            Awaiting approval
          </h2>
          {pendingRead.status === 'denied' ? (
            <AccessNotice what="posts awaiting approval" />
          ) : (
            <ErrorNote message="Posts awaiting approval could not be confirmed." />
          )}
        </section>
      ) : pending.length > 0 ? (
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

      {engagementSeries ? (
        <EngagementPanel series={engagementSeries} compact />
      ) : engagement.status === 'unavailable' ? (
        <ErrorNote message="Daily engagement could not be confirmed right now." />
      ) : (
        <p className="mb-24 text-sm text-text-muted">
          Daily engagement insights are not available to this account.
        </p>
      )}

      <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
        Your posts
      </h2>

      {posts === null ? (
        publishedRead.status === 'denied' ? (
          <AccessNotice what="your published posts" />
        ) : (
          <ErrorNote message="Your published posts could not be confirmed." />
        )
      ) : posts.length === 0 ? (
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

function PostRow({ post, pending = false }: { post: OwnContentRow; pending?: boolean }) {
  return (
    <CreatorPostRow
      pending={pending}
      post={{
        id: post.id,
        authorPage: post.authorPage,
        pageUnavailable: post.pageUnavailable,
        canDelete: post.canDelete,
        createdLabel: relativeTime(post.createdAt),
        audience: post.audience,
        edited: post.edited,
        body: post.body,
        reactionCount: post.reactionCount,
        commentCount: post.commentCount,
        shareCount: post.shareCount,
      }}
    />
  );
}
