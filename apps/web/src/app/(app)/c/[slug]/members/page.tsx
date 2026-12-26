import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { CommunityMemberView, CommunityView, Page, ProfileView } from '@/lib/types';
import { absoluteTime, relativeTime } from '@/lib/format';
import { canAdminister, canModerate, roleLabel } from '@/lib/communities';
import { getT } from '@/i18n/server';
import { Avatar } from '../../../Avatar';
import { MemberActions } from './MemberActions';
import { CommunityOwnershipScope, TransferOwnershipControl } from './TransferOwnershipControl';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('communityModeration.members.title') };
}

const PAGE_SIZE = 30;

/**
 * The roster.
 *
 * <h2>A short page does not mean the end of the list</h2>
 * The server computes "has more" from the row count *before* dropping members whose account no longer resolves in
 * the directory, so a page can legitimately come back shorter than the limit with `nextCursor` still set. Paging
 * must therefore be driven by `nextCursor` alone. This is the opposite of the messaging convention, where a short
 * page *is* the signal — worth stating, because applying the wrong one here silently truncates a roster.
 *
 * <h2>Why the roster needs content access and the community page does not</h2>
 * A roster is a list of real people, and for a `RESTRICTED` community "who is in here" is exactly what membership
 * protects. So this endpoint answers 403 to a non-member of a restricted community even though the community page
 * itself renders fine. The link to here is only offered to members, and the 403 is handled anyway — a link can be
 * shared, bookmarked, or followed after leaving.
 */
export default async function MembersPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { slug } = await params;
  const { cursor } = await searchParams;
  const t = await getT();

  let community: CommunityView;
  try {
    community = await api<CommunityView>(`/api/v1/communities/by-slug/${encodeURIComponent(slug)}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      notFound();
    }
    throw error;
  }

  const query = new URLSearchParams({ limit: String(PAGE_SIZE) });
  if (cursor) {
    query.set('cursor', cursor);
  }

  let roster: Page<CommunityMemberView> | null = null;
  let refused = false;
  try {
    roster = await api<Page<CommunityMemberView>>(
      `/api/v1/communities/${community.id}/members?${query}`,
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      // Restricted and the viewer is not a member, or quarantined. An explanation, not an error.
      refused = true;
    } else if (error instanceof ApiError && error.status === 404) {
      notFound();
    } else {
      throw error;
    }
  }

  const moderator = canModerate(community);
  const owner = canAdminister(community);
  const currentViewer = moderator
    ? await api<ProfileView>('/api/v1/users/me', {
        expectedStatus: 200,
        rejectRedirect: true,
      }).catch(() => null)
    : null;
  const currentModeratorId =
    currentViewer?.userId &&
    (owner
      ? currentViewer.userId === community.ownerId
      : currentViewer.userId !== community.ownerId)
      ? currentViewer.userId
      : undefined;

  if (moderator && !currentModeratorId)
    return (
      <section role="alert" className="nx-card p-12 space-y-4">
        <p>{t('communityModeration.members.memberUnconfirmed')}</p>
        <a href={`/c/${community.slug}/members`} className="nx-btn-secondary">
          {t('communityModeration.members.reviewMembers')}
        </a>
      </section>
    );

  return (
    <CommunityOwnershipScope
      key={`${community.id}:${currentModeratorId ?? 'not-moderator'}:${community.viewerRole ?? 'none'}`}
      communityId={community.id}
      slug={community.slug}
      ownerViewerId={owner ? currentModeratorId : undefined}
      moderatorViewerId={moderator && !owner ? currentModeratorId : undefined}
    >
      <section aria-labelledby="roster-heading" className="space-y-16">
        <div className="flex items-center gap-12">
          <Link
            href={`/c/${community.slug}`}
            aria-label={t('communities.backToCommunity')}
            className="nx-btn-ghost px-8"
          >
            <span aria-hidden="true">←</span>
          </Link>
          <div className="min-w-0">
            <h1 id="roster-heading" className="truncate text-xl font-bold text-text">
              {t('communityModeration.members.title')}
            </h1>
            <p className="truncate text-xs text-text-muted">
              {community.name}
              <span aria-hidden="true"> · </span>
              {/*
              `totalCount` is the community's maintained counter and is populated on this endpoint. Preferred over
              `items.length`, which is one page. Falls back to the view's own count rather than to zero — the two
              come from the same column, so they agree.
            */}
              {t('common.members', { count: roster?.totalCount ?? community.memberCount })}
            </p>
          </div>
        </div>

        {refused ? (
          <div className="nx-card p-24 text-center">
            <p className="text-sm font-medium text-text">
              {t('communityModeration.members.refusedTitle')}
            </p>
            <p className="mx-auto mt-8 max-w-prose text-xs text-text-muted">
              {t('communityModeration.members.refusedBody')}
            </p>
            <Link href={`/c/${community.slug}`} className="nx-btn-secondary mt-16">
              {t('communities.backToCommunity')}
            </Link>
          </div>
        ) : null}

        {roster?.items.length === 0 ? (
          <p className="nx-card p-24 text-center text-sm text-text-muted">
            {cursor
              ? t('communityModeration.members.noMoreOnPage')
              : t('communityModeration.members.none')}
          </p>
        ) : null}

        {roster && roster.items.length > 0 ? (
          <ul className="nx-card divide-y divide-border">
            {roster.items.map((member) => {
              const name =
                member.displayName ??
                member.handle ??
                t('communityModeration.members.accountUnavailable');
              return (
                <li key={member.userId} className="flex flex-wrap items-center gap-12 p-12">
                  {member.handle ? (
                    <Link
                      href={`/u/${member.handle}`}
                      className="nx-focusable rounded-full"
                      tabIndex={-1}
                      aria-hidden="true"
                    >
                      <Avatar displayName={name} size="md" />
                    </Link>
                  ) : (
                    <Avatar displayName="?" size="md" />
                  )}

                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-6 text-sm font-semibold text-text">
                      {member.handle ? (
                        <Link
                          href={`/u/${member.handle}`}
                          className="nx-focusable truncate rounded-sm hover:underline"
                        >
                          {name}
                        </Link>
                      ) : (
                        <span className="truncate text-text-muted">{name}</span>
                      )}
                      {member.role !== 'MEMBER' ? (
                        <span className="shrink-0 rounded-full bg-accent-subtle px-6 text-2xs font-semibold text-accent-text">
                          {roleLabel(member.role)}
                        </span>
                      ) : null}
                    </p>
                    <p className="truncate text-xs text-text-muted">
                      {member.handle
                        ? `@${member.handle}`
                        : t('communityModeration.members.accountGone')}
                      <span aria-hidden="true"> · </span>
                      {t('communityModeration.members.joined')}{' '}
                      <time dateTime={member.joinedAt} title={absoluteTime(member.joinedAt)}>
                        {relativeTime(member.joinedAt)}
                      </time>
                    </p>
                  </div>

                  {/*
                  Controls are offered only where the server will accept them.

                  The rank rule is strict — no role outranks itself — so a moderator may act on a `MEMBER` and
                  nobody else, while an owner may act on a `MODERATOR` too. Offering the control more widely would
                  produce a 403 on a row plainly visible on screen, and offering it on the viewer's own row would
                  produce a 422 (leaving is a different endpoint with different consequences).
                */}
                  {moderator &&
                  currentModeratorId &&
                  member.userId !== currentModeratorId &&
                  (member.role === 'MEMBER' || (owner && member.role === 'MODERATOR')) ? (
                    <div className="w-full sm:w-auto flex flex-col items-start sm:items-end gap-6">
                      <MemberActions
                        memberName={name}
                        scope={{
                          communityId: community.id,
                          slug: community.slug,
                          viewerId: currentModeratorId,
                          viewerRole: owner ? 'OWNER' : 'MODERATOR',
                          memberId: member.userId,
                          memberRole: member.role,
                          memberHandle: member.handle ?? null,
                          joinedAt: member.joinedAt,
                          cursor,
                        }}
                      />
                      {owner &&
                      !community.quarantined &&
                      member.handle &&
                      (member.role === 'MEMBER' || member.role === 'MODERATOR') ? (
                        <TransferOwnershipControl
                          memberName={name}
                          scope={{
                            communityId: community.id,
                            slug: community.slug,
                            expectedViewerId: community.ownerId,
                            newOwnerId: member.userId,
                            targetHandle: member.handle,
                            targetRole: member.role,
                            cursor,
                          }}
                        />
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}

        {roster?.nextCursor ? (
          <nav
            aria-label={t('communityModeration.members.pagination')}
            className="flex justify-center"
          >
            <Link
              href={`/c/${community.slug}/members?cursor=${encodeURIComponent(roster.nextCursor)}`}
              className="nx-btn-secondary"
            >
              {t('communityModeration.members.more')}
            </Link>
          </nav>
        ) : null}
      </section>
    </CommunityOwnershipScope>
  );
}
