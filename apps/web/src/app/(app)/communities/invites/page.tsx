import Link from 'next/link';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import type { CommunityInviteView, JoinRequestView } from '@/lib/types';
import { absoluteTime, relativeTime } from '@/lib/format';
import { memberCountLabel, visibilityExplanation, visibilityLabel } from '@/lib/communities';
import { Avatar } from '../../Avatar';
import { InviteActions } from './InviteActions';
import { WithdrawRequestButton } from './WithdrawRequestButton';

export const metadata: Metadata = { title: 'Community invitations' };

/**
 * Invitations received, and join requests the caller is waiting on.
 *
 * <h2>Why these two lists share a page</h2>
 * They are the two ways a membership can be in flight, and both are things the person is waiting to hear about.
 * Splitting them across two screens would mean checking two places to answer one question.
 *
 * <h2>Why the invitation carries its own community details</h2>
 * `CommunityInviteView` embeds the community's name, slug, visibility and member count rather than just an id —
 * and that is load-bearing rather than a convenience. An invitation is frequently to a `PRIVATE` community, which
 * the invitee is not yet a member of, so fetching it by id would answer **404**. Rendering from the embedded
 * fields is the only thing that works.
 *
 * Both endpoints return **bare arrays** with a `limit` and no cursor.
 */
export default async function CommunityInvitesPage() {
  const [invites, requests] = await Promise.all([
    api<CommunityInviteView[]>('/api/v1/communities/invites?limit=50'),
    // The caller's own pending join requests, across every community. Allowed to fail alone — it is the second
    // list on the page and its absence should not cost the first.
    api<JoinRequestView[]>('/api/v1/communities/join-requests/mine?limit=50').catch(() => null),
  ]);

  return (
    <div className="space-y-24">
      <div className="flex items-center gap-12">
        <Link href="/communities" aria-label="Back to communities" className="nx-btn-ghost px-8">
          <span aria-hidden="true">←</span>
        </Link>
        <h1 className="text-xl font-bold text-text">Invitations</h1>
      </div>

      {/* ------------------------------------------------------------- invitations */}

      <section aria-labelledby="invites-heading" className="space-y-8">
        <h2 id="invites-heading" className="text-base font-semibold text-text">
          Invitations to you
        </h2>

        {invites.length === 0 ? (
          <p className="nx-card p-24 text-center text-sm text-text-muted">
            No invitations waiting.
          </p>
        ) : (
          <ul className="nx-card divide-y divide-border">
            {invites.map((invite) => (
              <li key={invite.id} className="space-y-8 p-12">
                <div className="flex items-start gap-12">
                  {/*
                    Not linked to /c/[slug]. For a PRIVATE community that page 404s until the invitation is
                    accepted, so the link would be broken exactly when it matters most. The embedded fields carry
                    everything needed to decide.
                  */}
                  <Avatar displayName={invite.communityName} size="md" />

                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-6 text-sm font-semibold text-text">
                      <span className="truncate">{invite.communityName}</span>
                      <span
                        title={visibilityExplanation(invite.communityVisibility)}
                        className="shrink-0 rounded-full border border-border px-6 text-2xs font-medium text-text-muted"
                      >
                        {visibilityLabel(invite.communityVisibility)}
                      </span>
                    </p>
                    <p className="truncate text-xs text-text-muted">
                      @{invite.communitySlug}
                      <span aria-hidden="true"> · </span>
                      {memberCountLabel(invite.communityMemberCount)}
                    </p>
                    <p className="mt-4 text-xs text-text-muted">
                      Invited by{' '}
                      {invite.inviterHandle ? (
                        <Link
                          href={`/u/${invite.inviterHandle}`}
                          className="nx-focusable rounded-sm font-medium text-text hover:underline"
                        >
                          @{invite.inviterHandle}
                        </Link>
                      ) : (
                        'a member'
                      )}
                      <span aria-hidden="true"> · </span>
                      <time dateTime={invite.createdAt} title={absoluteTime(invite.createdAt)}>
                        {relativeTime(invite.createdAt)}
                      </time>
                    </p>
                  </div>
                </div>

                <div className="pl-52">
                  <InviteActions inviteId={invite.id} communitySlug={invite.communitySlug} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ------------------------------------------------------------- own requests */}

      <section aria-labelledby="pending-heading" className="space-y-8">
        <h2 id="pending-heading" className="text-base font-semibold text-text">
          Requests you have sent
        </h2>

        {requests === null ? (
          <p role="alert" className="nx-card p-16 text-xs text-danger">
            We could not load your requests just now.
          </p>
        ) : requests.length === 0 ? (
          <p className="nx-card p-24 text-center text-sm text-text-muted">
            You are not waiting on any communities.
          </p>
        ) : (
          <>
            <ul className="nx-card divide-y divide-border">
              {requests.map((request) => (
                <li key={request.id} className="flex items-center gap-12 p-12">
                  <div className="min-w-0 flex-1">
                    {/*
                      `JoinRequestView` carries the community *id* and no name, so there is nothing to render but
                      the id — and a UUID on screen is meaningless. The link is the honest option: for a community
                      whose request is pending the viewer is a non-member, so `/c/[slug]` only works if it is
                      public or restricted, and there is no slug here anyway.

                      So this row states what it can: when it was asked, and the message that was sent. Naming the
                      community would need an extra field on the endpoint, which is recorded in TODO.md.
                    */}
                    <p className="text-sm font-medium text-text">Waiting for a decision</p>
                    <p className="text-xs text-text-muted">
                      asked{' '}
                      <time dateTime={request.createdAt} title={absoluteTime(request.createdAt)}>
                        {relativeTime(request.createdAt)}
                      </time>
                    </p>
                    {request.message ? (
                      <p className="mt-4 whitespace-pre-wrap break-words text-xs text-text">
                        “{request.message}”
                      </p>
                    ) : null}
                  </div>

                  <WithdrawRequestButton requestId={request.id} />
                </li>
              ))}
            </ul>
            <p className="text-2xs text-text-subtle">
              Moderators are not required to answer, and a refusal is not announced. Withdrawing
              lets you ask again later.
            </p>
          </>
        )}
      </section>
    </div>
  );
}
