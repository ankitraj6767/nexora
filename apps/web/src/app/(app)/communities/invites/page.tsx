import Link from 'next/link';
import type { Metadata } from 'next';
import { readCommunityInviteTray } from './invite-tray';
import { absoluteTime, relativeTime } from '@/lib/format';
import { visibilityExplanation, visibilityLabel } from '@/lib/communities';
import { getT } from '@/i18n/server';
import { Avatar } from '../../Avatar';
import { InviteActions } from './InviteActions';
import { WithdrawRequestButton } from './WithdrawRequestButton';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('communities.invites.metaTitle') };
}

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
  const t = await getT();
  const { invites, requests, viewerId } = await readCommunityInviteTray();

  return (
    <div className="space-y-24">
      <div className="flex items-center gap-12">
        <Link
          href="/communities"
          aria-label={t('communities.new.back')}
          className="nx-btn-ghost px-8"
        >
          <span aria-hidden="true">←</span>
        </Link>
        <h1 className="text-xl font-bold text-text">{t('communities.invites.title')}</h1>
      </div>

      {!viewerId ? (
        <p role="alert" className="nx-card p-12 text-xs text-danger">
          {t('common.genericError')}{' '}
          <a href="/communities/invites" className="nx-focusable underline">
            {t('communities.invites.reviewInvitations')}
          </a>
        </p>
      ) : null}
      {/* ------------------------------------------------------------- invitations */}

      <section aria-labelledby="invites-heading" className="space-y-8">
        <h2 id="invites-heading" className="text-base font-semibold text-text">
          {t('communities.invites.toYou')}
        </h2>

        {invites === null ? (
          <div role="alert" className="nx-card space-y-8 p-16 text-xs text-danger">
            <p>{t('communities.invites.incomingUnavailable')}</p>
            <a href="/communities/invites" className="nx-btn-secondary">
              {t('common.retry')}
            </a>
          </div>
        ) : invites.length === 0 ? (
          <p className="nx-card p-24 text-center text-sm text-text-muted">
            {t('communities.invites.none')}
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
                      {t('common.members', { count: invite.communityMemberCount })}
                    </p>
                    <p className="mt-4 text-xs text-text-muted">
                      {t('communities.invites.invitedBy')}{' '}
                      {invite.inviterHandle ? (
                        <Link
                          href={`/u/${invite.inviterHandle}`}
                          className="nx-focusable rounded-sm font-medium text-text hover:underline"
                        >
                          @{invite.inviterHandle}
                        </Link>
                      ) : (
                        t('communities.invites.aMember')
                      )}
                      <span aria-hidden="true"> · </span>
                      <time dateTime={invite.createdAt} title={absoluteTime(invite.createdAt)}>
                        {relativeTime(invite.createdAt)}
                      </time>
                    </p>
                  </div>
                </div>

                <div className="ps-52">
                  {viewerId ? (
                    <InviteActions
                      key={viewerId + ':' + invite.id}
                      viewerId={viewerId}
                      inviteId={invite.id}
                      communitySlug={invite.communitySlug}
                    />
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ------------------------------------------------------------- own requests */}

      <section aria-labelledby="pending-heading" className="space-y-8">
        <h2 id="pending-heading" className="text-base font-semibold text-text">
          {t('communities.invites.sent')}
        </h2>

        {requests === null ? (
          <div role="alert" className="nx-card space-y-8 p-16 text-xs text-danger">
            <p>{t('communities.invites.sentError')}</p>
            <a href="/communities/invites" className="nx-btn-secondary">
              {t('common.retry')}
            </a>
          </div>
        ) : requests.length === 0 ? (
          <p className="nx-card p-24 text-center text-sm text-text-muted">
            {t('communities.invites.sentNone')}
          </p>
        ) : (
          <>
            <ul className="nx-card divide-y divide-border">
              {requests.map((request) => (
                <li
                  key={request.id}
                  className="flex flex-col items-stretch gap-12 p-12 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0 flex-1">
                    {/*
                      `JoinRequestView` carries the community *id* and no name, so there is nothing to render but
                      the id — and a UUID on screen is meaningless. The link is the honest option: for a community
                      whose request is pending the viewer is a non-member, so `/c/[slug]` only works if it is
                      public or restricted, and there is no slug here anyway.

                      So this row states what it can: when it was asked, and the message that was sent. Naming the
                      community would need an extra field on the endpoint, which is recorded in TODO.md.
                    */}
                    <p className="text-sm font-medium text-text">
                      {t('communities.invites.waitingDecision')}
                    </p>
                    <p className="text-xs text-text-muted">
                      {t('communities.invites.asked')}{' '}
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

                  {viewerId ? (
                    <WithdrawRequestButton
                      key={viewerId + ':' + request.id}
                      viewerId={viewerId}
                      requestId={request.id}
                    />
                  ) : null}
                </li>
              ))}
            </ul>
            <p className="text-2xs text-text-subtle">{t('communities.invites.footer')}</p>
          </>
        )}
      </section>
    </div>
  );
}
