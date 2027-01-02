import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { exactCount, relativeTime, shortDate } from '@/lib/format';
import { AccessNotice, ErrorNote, PageHeader, StatTile } from '@/components/ui';
import { JoinRequestControls, PendingPostControls } from './ModerationControls';
import { readCommunity, QUEUE_LIMIT } from './community-read';
import { PostMediaPreview } from '@/components/PostMediaPreview';
import { CommunityPresentationForm } from './CommunityPresentationForm';
import { communityDisplayName } from './presentation-receipt';

export const metadata: Metadata = { title: 'Community' };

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
 * Role changes, bans and rules are managed in the main app. This screen shows owner presentation, decision queues and links
 * to the separate read-only roster and community moderation activity.
 */
export default async function CommunityModerationPage({
  params,
  searchParams,
}: {
  params: Promise<{ communityId: string }>;
  searchParams?: Promise<{ joinCursor?: string | string[] }>;
}) {
  const { communityId } = await params;

  const { joinCursor } = (await searchParams) ?? {};
  const result = await readCommunity(communityId, joinCursor);
  if (result.status === 'missing') notFound();
  if (result.status !== 'ready')
    return (
      <>
        <PageHeader title="Community" />
        {result.status === 'denied' ? (
          <AccessNotice what="community moderation" />
        ) : (
          <ErrorNote message="This community could not be confirmed. Try again." />
        )}
        <Link href="/communities" className="nx-btn-secondary">
          All communities
        </Link>
      </>
    );
  const { community } = result;
  const requests = result.requests.status === 'ready' ? result.requests.value : null;
  const first = `/communities/${encodeURIComponent(community.id)}`;
  const pending = result.pending.status === 'ready' ? result.pending.value : null;

  return (
    <>
      <PageHeader
        title={communityDisplayName(community.name, community.slug)}
        description={`c/${community.slug} · ${community.visibility.toLowerCase()} · you are ${community.viewerRole?.toLowerCase() ?? 'not a member'}`}
        action={
          <div className="flex flex-wrap gap-8">
            <Link
              href={`/communities/${encodeURIComponent(community.id)}/activity`}
              className="nx-btn-secondary"
            >
              Members and activity
            </Link>
            <Link
              href={`/communities/${encodeURIComponent(community.id)}/context`}
              prefetch={false}
              className="nx-btn-secondary"
            >
              Rules and announcements
            </Link>
            <Link
              href={`/communities/${encodeURIComponent(community.id)}/events`}
              prefetch={false}
              className="nx-btn-secondary"
            >
              Upcoming events
            </Link>
            <Link
              href={`/communities/${encodeURIComponent(community.id)}/posts`}
              prefetch={false}
              className="nx-btn-secondary"
            >
              Published posts
            </Link>
            <Link href="/communities" className="nx-btn-secondary">
              All communities
            </Link>
          </div>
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

      {community.viewerRole === 'OWNER' ? (
        <section className="mb-24">
          <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
            Community details
          </h2>
          {community.presentation ? (
            <CommunityPresentationForm
              key={`${community.presentation.ownerId}:${community.id}`}
              community={community.presentation}
            />
          ) : (
            <ErrorNote message="The current community details could not be confirmed for editing." />
          )}
        </section>
      ) : null}
      <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
        Join requests
        {requests && requests.items.length > 0 ? (
          <span className="ml-8 font-normal normal-case tracking-normal text-text-subtle">
            {exactCount(requests.items.length)}
            {requests.nextCursor ? '+' : ''} waiting, oldest first
          </span>
        ) : null}
      </h2>
      {result.requests.status === 'unavailable' ? (
        <div className="space-y-8">
          <ErrorNote message="This community’s join requests could not be confirmed." />
          <Link href={first} className="nx-btn-secondary">
            {joinCursor != null ? 'Back to the first page' : 'Try again'}
          </Link>
        </div>
      ) : requests === null ? (
        <AccessNotice what="this community's join requests (moderators and the owner only)" />
      ) : requests.items.length === 0 ? (
        <p className="nx-card mb-24 p-16 text-sm text-text-muted">
          {requests.nextCursor
            ? 'No join requests are available on this page. More may be available on the next page.'
            : 'No join requests are available to review.'}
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

      {requests && (joinCursor != null || requests.nextCursor) ? (
        <nav aria-label="Join request pages" className="mb-24 flex gap-8">
          {joinCursor != null ? (
            <Link href={first} className="nx-btn-secondary">
              Back to the first page
            </Link>
          ) : null}
          {requests.nextCursor ? (
            <Link
              href={`${first}?joinCursor=${encodeURIComponent(requests.nextCursor)}`}
              className="nx-btn-secondary"
            >
              Later requests
            </Link>
          ) : null}
        </nav>
      ) : null}

      <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
        Held posts
        {pending && pending.length > 0 ? (
          <span className="ml-8 font-normal normal-case tracking-normal text-text-subtle">
            {exactCount(pending.length)}
            {pending.length >= QUEUE_LIMIT ? '+' : ''} waiting, oldest first
          </span>
        ) : null}
      </h2>
      {result.pending.status === 'unavailable' ? (
        <ErrorNote message="This community’s held posts could not be confirmed." />
      ) : pending === null ? (
        <AccessNotice what="this community's held posts (moderators and the owner only)" />
      ) : pending.length === 0 ? (
        <p className="nx-card p-16 text-sm text-text-muted">
          No held posts are available to review.
        </p>
      ) : (
        <ul className="nx-card divide-y divide-border">
          {pending.map((post) => (
            <li key={post.id} className="space-y-8 p-16">
              <div className="flex flex-wrap items-baseline gap-8">
                <span className="font-medium text-text">
                  {post.authorDisplayName ?? 'Unknown author'}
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
              <p className="whitespace-pre-wrap text-sm text-text">
                {post.body || <span className="text-text-subtle">(no caption)</span>}
              </p>
              <PostMediaPreview media={post.attachments} />
              <PendingPostControls communityId={community.id} postId={post.id} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
