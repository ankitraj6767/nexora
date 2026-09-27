import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { api, apiOrForbidden, ApiError } from '@/lib/api';
import { exactCount, relativeTime, shortDate } from '@/lib/format';
import { AccessNotice, PageHeader, StatTile } from '@/components/ui';
import type { CommunityView, JoinRequestView, Page, PostView } from '@/lib/types';
import { JoinRequestControls, PendingPostControls } from './ModerationControls';

export const metadata: Metadata = { title: 'Community' };

const QUEUE_LIMIT = 50;

/**
 * One community's moderation queues: who is waiting to join, and which posts are waiting to publish.
 *
 * <h2>Both queues are oldest first, as the server returns them</h2>
 * A queue worked newest-first starves its oldest entries, and the oldest entry is the person who has been
 * waiting longest for an answer. Not re-sorted here.
 *
 * <h2>Each queue refuses on its own</h2>
 * Both need the caller to be a moderator or owner *of this community*, checked per request. A creator
 * demoted since the list loaded gets a per-panel notice rather than a broken page.
 *
 * <h2>What is not here</h2>
 * Member management, bans, rules and the moderation log all have endpoints and are managed in the web
 * app's community moderation screen; this studio screen is deliberately the two queues that need a
 * decision, so the count on the list page and the work on this page are the same thing.
 */
export default async function CommunityModerationPage({
  params,
}: {
  params: Promise<{ communityId: string }>;
}) {
  const { communityId } = await params;

  let community: CommunityView;
  try {
    community = await api<CommunityView>(`/api/v1/communities/${encodeURIComponent(communityId)}`);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) {
      notFound();
    }
    throw error;
  }

  const [requests, pending] = await Promise.all([
    apiOrForbidden<Page<JoinRequestView>>(
      `/api/v1/communities/${encodeURIComponent(communityId)}/join-requests?limit=${QUEUE_LIMIT}`,
    ),
    apiOrForbidden<PostView[]>(
      `/api/v1/posts/community/${encodeURIComponent(communityId)}/pending?limit=${QUEUE_LIMIT}`,
    ),
  ]);

  return (
    <>
      <PageHeader
        title={community.name}
        description={`c/${community.slug} · ${community.visibility.toLowerCase()} · you are ${community.viewerRole?.toLowerCase() ?? 'not a member'}`}
        action={
          <Link href="/communities" className="nx-btn-secondary">
            All communities
          </Link>
        }
      />

      <div className="mb-24 grid grid-cols-2 gap-12 sm:grid-cols-4">
        <StatTile value={community.memberCount} label="Members" />
        <StatTile value={community.postCount} label="Posts" />
        <StatTile
          value={community.approvalRequired ? 'Approval' : 'Open'}
          label="Joining"
          hint={community.approvalRequired ? 'moderators approve each request' : undefined}
        />
        <StatTile
          value={community.postApprovalRequired ? 'Held' : 'Direct'}
          label="Posting"
          hint={community.postApprovalRequired ? 'posts wait for a moderator' : undefined}
        />
      </div>

      <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
        Join requests
        {requests && requests.items.length > 0 ? (
          <span className="ml-8 font-normal normal-case tracking-normal text-text-subtle">
            {exactCount(requests.items.length)}
            {requests.nextCursor ? '+' : ''} waiting, oldest first
          </span>
        ) : null}
      </h2>
      {requests === null ? (
        <AccessNotice what="this community's join requests (moderators and the owner only)" />
      ) : requests.items.length === 0 ? (
        <p className="nx-card mb-24 p-16 text-sm text-text-muted">
          {community.approvalRequired
            ? 'Nobody is waiting to join.'
            : 'This community is open to join, so there are no requests to review.'}
        </p>
      ) : (
        <ul className="nx-card mb-24 divide-y divide-border">
          {requests.items.map((request) => {
            const applicant = request.handle
              ? `@${request.handle}`
              : (request.displayName ?? 'this person');
            return (
              <li key={request.id} className="space-y-8 p-16">
                <div className="flex flex-wrap items-baseline gap-8">
                  <span className="font-medium text-text">{request.displayName ?? applicant}</span>
                  {request.handle ? (
                    <span className="text-sm text-text-muted">@{request.handle}</span>
                  ) : null}
                  <time
                    className="ml-auto text-xs text-text-subtle"
                    dateTime={request.createdAt}
                    title={shortDate(request.createdAt)}
                  >
                    asked {relativeTime(request.createdAt)}
                  </time>
                </div>
                {request.message ? (
                  <p className="whitespace-pre-wrap text-sm text-text-muted">{request.message}</p>
                ) : (
                  <p className="text-sm text-text-subtle">No message.</p>
                )}
                <JoinRequestControls
                  communityId={community.id}
                  requestId={request.id}
                  applicant={applicant}
                />
              </li>
            );
          })}
        </ul>
      )}

      <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
        Held posts
        {pending && pending.length > 0 ? (
          <span className="ml-8 font-normal normal-case tracking-normal text-text-subtle">
            {exactCount(pending.length)}
            {pending.length >= QUEUE_LIMIT ? '+' : ''} waiting, oldest first
          </span>
        ) : null}
      </h2>
      {pending === null ? (
        <AccessNotice what="this community's held posts (moderators and the owner only)" />
      ) : pending.length === 0 ? (
        <p className="nx-card p-16 text-sm text-text-muted">
          {community.postApprovalRequired
            ? 'No posts are waiting for approval.'
            : 'Posts publish directly in this community, so nothing is held.'}
        </p>
      ) : (
        <ul className="nx-card divide-y divide-border">
          {pending.map((post) => (
            <li key={post.id} className="space-y-8 p-16">
              <div className="flex flex-wrap items-baseline gap-8">
                <span className="font-medium text-text">
                  {post.authorPage?.name ?? post.authorDisplayName ?? 'Unknown author'}
                </span>
                {post.authorHandle ? (
                  <span className="text-sm text-text-muted">@{post.authorHandle}</span>
                ) : null}
                <time
                  className="ml-auto text-xs text-text-subtle"
                  dateTime={post.createdAt}
                  title={shortDate(post.createdAt)}
                >
                  written {relativeTime(post.createdAt)}
                </time>
              </div>
              <p className="whitespace-pre-wrap text-sm text-text">{post.body}</p>
              <PendingPostControls communityId={community.id} postId={post.id} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
