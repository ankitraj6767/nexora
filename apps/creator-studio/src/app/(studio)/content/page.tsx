import type { Metadata } from 'next';
import Link from 'next/link';
import { api } from '@/lib/api';
import { PageHeader, EmptyState, ErrorNote, AccessNotice } from '@/components/ui';
import { readOwnContent, type OwnContentRow } from './own-post-list';
import { Composer } from './Composer';
import { readPublishablePages } from './publishable-pages';
import { ownAuthorId } from './post-receipt';
import { CreatorPostRow } from './PostRow';
import { relativeTime } from '@/lib/format';
import { EngagementPanel } from '@/components/EngagementPanel';
import {
  ENGAGEMENT_WINDOW,
  ENGAGEMENT_WINDOWS,
  readEngagementSeries,
  selectedEngagementWindow,
} from '@/lib/engagement-receipt';
import type { MetaConfig, OwnProfileView } from '@/lib/types';

export const metadata: Metadata = { title: 'Content' };

/**
 * The content library: compose a post, and see the ones already published with how each performed.
 *
 * The engagement numbers come straight off `PostView` — the same counts the API hands every reader —
 * so there is no separate analytics call and no risk of the two disagreeing. Posts held for a
 * community's approval are shown in their own section so an author can tell "under review" from "lost",
 * which is the honest distinction the API's `pendingApproval` flag exists to draw.
 */
export default async function ContentPage({
  searchParams,
}: {
  searchParams: Promise<{ days?: string | string[] }>;
}) {
  const days = selectedEngagementWindow((await searchParams).days);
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

  // The exact current creator dashboard alone supplies the page publication capability.
  // A denied or malformed response never exposes an identity as publishable.
  const draftOwner = ownAuthorId(me);
  const publishable = await readPublishablePages(draftOwner);
  /*
   * Whether to offer the scheduler. The server's own answer for this principal (`posts:schedule:write:own`),
   * so a plain account is never shown a control that would be refused. Absent counts as not allowed.
   */
  const canSchedule = me.canSchedulePosts === true;

  // Daily engagement across these posts, counted on the day it happened. Absent (403) for a personal account.
  const engagement = days === null ? null : await readEngagementSeries(days);
  const engagementSeries = engagement?.status === 'ready' ? engagement.series : null;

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
            <form action="/content/stories" method="get">
              <button type="submit" className="nx-btn-secondary">
                Story history
              </button>
            </form>
          </div>
        }
      />

      {publishable.status === 'unavailable' ? (
        <ErrorNote message="Page publishing identities could not be confirmed. You can still compose a personal post." />
      ) : null}
      <Composer
        key={draftOwner ?? 'unconfirmed'}
        draftOwner={draftOwner ?? undefined}
        maxChars={config.postBodyMaxChars}
        pages={publishable.status === 'ready' ? publishable.pages : []}
        canSchedule={canSchedule}
        maxMedia={config.mediaPerPostMax}
        maxPollOptions={config.pollOptionsMax}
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

      {engagement?.status !== 'denied' ? (
        <form action="/content" method="get" className="mb-12 flex flex-wrap items-end gap-8">
          <label className="flex flex-col gap-4 text-sm">
            Daily engagement period (UTC)
            <select
              name="days"
              defaultValue={String(days ?? ENGAGEMENT_WINDOW)}
              className="nx-input"
            >
              {ENGAGEMENT_WINDOWS.map((window) => (
                <option key={window} value={window}>
                  Last {window} days
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="nx-btn-secondary">
            Apply period
          </button>
        </form>
      ) : null}
      {days === null ? (
        <div className="mb-24">
          <ErrorNote message="Choose a supported daily engagement period." />
          <Link href="/content" prefetch={false} className="nx-btn-secondary">
            Return to last 30 days
          </Link>
        </div>
      ) : engagementSeries ? (
        <EngagementPanel series={engagementSeries} compact />
      ) : engagement?.status === 'unavailable' ? (
        <ErrorNote message="Daily engagement could not be confirmed right now." />
      ) : (
        <p className="mb-24 text-sm text-text-muted">
          Daily engagement insights are not available to this account.
        </p>
      )}

      <div className="mb-12 flex flex-wrap items-center justify-between gap-8">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-text-muted">
          Your recent posts
        </h2>
        <Link href="/content/published" prefetch={false} className="nx-btn-secondary">
          Browse published history
        </Link>
      </div>
      <p className="mb-12 text-xs text-text-subtle">
        Up to 30 recent published posts in this preview.
      </p>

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
        archiveTarget: post.archiveTarget,
        createdLabel: relativeTime(post.createdAt),
        audience: post.audience,
        edited: post.edited,
        body: post.body,
        poll: post.poll,
        placeLabel: post.placeLabel,
        privacyLabel: post.privacyLabel,
        mediaLabel: post.mediaLabel,
        reactionCount: post.reactionCount,
        commentCount: post.commentCount,
        shareCount: post.shareCount,
      }}
    />
  );
}
