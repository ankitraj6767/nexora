import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type {
  CommunityAnnouncementView,
  CommunityRuleView,
  CommunityView,
  MetaConfig,
  Page,
  PostView,
  CommunityMemberView,
  EventView,
} from '@/lib/types';
import { absoluteTime, relativeTime } from '@/lib/format';
import { brand } from '@nexora/design-tokens';
import { getViewer } from '@/lib/viewer';
import { readViewerMetadata } from '@/lib/viewer-metadata';
import { NOINDEX, absoluteUrl, describe, publicMetadata } from '@/lib/seo';
import { getT } from '@/i18n/server';
import { memberQuarantineNotice } from '@/lib/community-quarantine-notice';
import { CommunityQuarantineNotice } from './CommunityQuarantineNotice';
import { communityReportOwner } from '@/lib/community-report-scope';
import { ReportDialog } from '@/app/(app)/ReportDialog';
import { reportReasons } from '@/app/(app)/report-actions';
import { JsonLd } from '@/app/JsonLd';
import {
  canModerate,
  canInviteCommunity,
  canAdminister,
  roleLabel,
  viewerStanding,
  visibilityExplanation,
  visibilityLabel,
} from '@/lib/communities';
import { Avatar } from '@/app/(app)/Avatar';
import { PostCard } from '@/app/(app)/PostCard';
import { RetryFeedButton } from '@/app/(app)/feed/RetryFeedButton';
import { MembershipButton } from './MembershipButton';
import { CommunityInvitePicker } from './CommunityInvitePicker';
import { CommunityComposer } from './CommunityComposer';
import { AnnouncementComposer } from './AnnouncementComposer';
import { AnnouncementActions } from './AnnouncementActions';
import { CommunityAnnouncementScope } from './AnnouncementScope';
import { announcementSelection } from '@/lib/community-announcement-receipt';
import type { ModerationScope } from '@/lib/community-moderation-receipt';
import { EventCard } from '@/app/(app)/events/EventCard';
import { PinButton } from './PinButton';
import { CommunityPinScope } from './CommunityPinScope';
import { exactLiveCommunityPost, visiblePinIds } from '@/lib/community-pin-receipt';
import { RemovePostButton } from './RemovePostButton';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const t = await getT();
  // A signed-in denial must never expose anonymous copy in a not-found document. Only
  // the authorized same community's PUBLIC anonymous projection is eligible for SEO.
  const { publicRecord: community } = await readViewerMetadata(
    (anonymous) =>
      api<CommunityView>(`/api/v1/communities/by-slug/${encodeURIComponent(slug)}`, { anonymous }),
    (record) => record.id,
  );
  if (community?.visibility !== 'PUBLIC') {
    return { title: `@${slug}`, robots: NOINDEX };
  }
  return publicMetadata({
    title: t('communities.page.metaTitle', { name: community.name, brand: brand.name }),
    description: describe(community.description) ?? `${community.name} · @${community.slug}`,
    path: `/c/${community.slug}`,
    indexable: !community.quarantined,
  });
}

/** Posts per page of the community timeline. */
const COMMUNITY_PAGE_SIZE = 20;
type TimelinePosition =
  | { kind: 'latest' }
  | { kind: 'legacy' | 'cursor'; value: string }
  | { kind: 'invalid' };
type TimelineReceipt =
  | { kind: 'ready'; items: PostView[]; next: { kind: 'legacy' | 'cursor'; value: string } | null }
  | { kind: 'invalid' | 'unavailable' };
function timelineInstant(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(value);
  if (!match?.[1]) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== match[1]) return null;
  return `${match[1]}.${(match[2] ?? '').padEnd(9, '0')}`;
}
function timelinePosition(before: unknown, cursor: unknown): TimelinePosition {
  if (before !== undefined && cursor !== undefined) return { kind: 'invalid' };
  if (before !== undefined)
    return typeof before === 'string' && timelineInstant(before)
      ? { kind: 'legacy', value: before }
      : { kind: 'invalid' };
  if (cursor !== undefined)
    return typeof cursor === 'string' && cursor.trim() !== ''
      ? { kind: 'cursor', value: cursor }
      : { kind: 'invalid' };
  return { kind: 'latest' };
}
function timelineHref(slug: string, next?: { kind: 'legacy' | 'cursor'; value: string }) {
  return `/c/${encodeURIComponent(slug)}${next ? `?${next.kind === 'legacy' ? 'before' : 'communityCursor'}=${encodeURIComponent(next.value)}` : ''}#posts-heading`;
}
async function loadCommunityTimeline(
  communityId: string,
  anonymous: boolean,
  position: TimelinePosition,
): Promise<TimelineReceipt> {
  if (position.kind === 'invalid') return { kind: 'invalid' };
  try {
    if (position.kind === 'legacy') {
      const rows = await api<PostView[]>(
        `/api/v1/posts/community/${communityId}?limit=${COMMUNITY_PAGE_SIZE}&before=${encodeURIComponent(position.value)}`,
        { anonymous },
      );
      if (!Array.isArray(rows)) return { kind: 'unavailable' };
      const items = anonymous ? rows.filter((post) => post.audience === 'PUBLIC') : rows;
      const tail = items.length >= COMMUNITY_PAGE_SIZE ? items.at(-1)?.createdAt : undefined;
      return {
        kind: 'ready',
        items,
        next:
          tail && timelineInstant(tail) && tail !== position.value
            ? { kind: 'legacy', value: tail }
            : null,
      };
    }
    const query = new URLSearchParams({ limit: String(COMMUNITY_PAGE_SIZE) });
    if (position.kind === 'cursor') query.set('cursor', position.value);
    const result = await api<Page<PostView> & { empty?: boolean }>(
      `/api/v1/posts/community/${communityId}/page?${query}`,
      { anonymous, expectedStatus: 200, noRetry: true, rejectRedirect: true },
    );
    if (
      !result ||
      !Array.isArray(result.items) ||
      result.items.length > COMMUNITY_PAGE_SIZE ||
      result.totalCount !== null ||
      result.empty !== (result.items.length === 0) ||
      !(
        result.nextCursor === null ||
        (typeof result.nextCursor === 'string' &&
          result.nextCursor.trim() !== '' &&
          result.items.length > 0 &&
          (position.kind !== 'cursor' || result.nextCursor !== position.value))
      )
    )
      return { kind: 'unavailable' };
    const ids = new Set<string>();
    let previous: { when: string; id: string } | undefined;
    for (const item of result.items) {
      if (
        !exactLiveCommunityPost(item, communityId) ||
        !['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS', 'PRIVATE', 'CUSTOM'].includes(
          item.audience,
        ) ||
        (anonymous && item.audience !== 'PUBLIC')
      )
        return { kind: 'unavailable' };
      const when = timelineInstant(item.createdAt),
        id = item.id.toLowerCase();
      if (
        !when ||
        /[1-9]/.test(when.slice(-3)) ||
        ids.has(id) ||
        (previous && (when > previous.when || (when === previous.when && id >= previous.id)))
      )
        return { kind: 'unavailable' };
      ids.add(id);
      previous = { when, id };
    }
    return {
      kind: 'ready',
      items: result.items,
      next: result.nextCursor === null ? null : { kind: 'cursor', value: result.nextCursor },
    };
  } catch (error) {
    return position.kind !== 'legacy' &&
      error instanceof ApiError &&
      error.status === 400 &&
      error.code === 'INVALID_CURSOR'
      ? { kind: 'invalid' }
      : { kind: 'unavailable' };
  }
}

/**
 * One community.
 *
 * <h2>The visibility rule, and why this page never probes for it</h2>
 * Three levels, three different behaviours, and the client's job is to render what it was given rather than to
 * discover the rule by trial:
 *
 *   - `PRIVATE` and the viewer is not a member → the API answers **404**, with the same error code as a slug that
 *     was never registered. This page calls `notFound()`. A 403 here would confirm the community exists, and for
 *     a private support group that confirmation *is* the harm.
 *   - `RESTRICTED` and the viewer is not a member → the community, its description and its **rules** come back
 *     200, while the roster and announcements would answer 403. The rules are readable on purpose: they are the
 *     terms of joining, and putting them behind membership would mean every member accepted terms they could not
 *     read.
 *   - `PUBLIC` → everything readable, signed out included.
 *
 * `CommunityView.canRead` is the field that decides whether the contents are fetched at all. Using it rather than
 * issuing the request and interpreting a 403 matters for two reasons: it avoids a guaranteed-failing request on
 * every restricted community, and it keeps the authorization decision on the server where `adr/0007` puts it.
 * This page contains no logic that infers access from `visibility` directly.
 */
export default async function CommunityPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ before?: string | string[]; communityCursor?: string | string[] }>;
}) {
  const { slug } = await params;
  const { before, communityCursor } = await searchParams;
  const position = timelinePosition(before, communityCursor);
  const newest = position.kind === 'latest';
  const [viewer, t] = await Promise.all([getViewer(), getT()]);
  const anonymous = viewer.kind !== 'signed-in';

  let community: CommunityView;
  try {
    community = await api<CommunityView>(
      `/api/v1/communities/by-slug/${encodeURIComponent(slug)}`,
      {
        anonymous,
      },
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      // Absent, closed, or private to this viewer. Deliberately indistinguishable.
      notFound();
    }
    throw error;
  }
  // A stranger sees public communities only. RESTRICTED shows its shell to signed-in non-members (that is
  // how they decide to ask to join), but brief §83 is explicit that nothing non-public is server-rendered
  // for an anonymous reader, so for them it is simply not found.
  if (anonymous && community.visibility !== 'PUBLIC') {
    notFound();
  }

  /*
   * Rules are fetched unconditionally; contents only when `canRead`.
   *
   * The two `catch`es differ on purpose. Rules failing is a degraded page — show the community without them.
   * Announcements and the roster are only requested when the server has already said they will succeed, so a
   * failure there is genuinely unexpected and still must not take the page down.
   */
  const [rules, announcements, roster, postsReceipt, meta, events, pins] = await Promise.all([
    api<CommunityRuleView[]>(`/api/v1/communities/${community.id}/rules`, { anonymous }).catch(
      () => null,
    ),
    community.canRead
      ? api<CommunityAnnouncementView[]>(
          `/api/v1/communities/${community.id}/announcements?limit=20`,
          { anonymous },
        ).catch(() => null)
      : Promise.resolve(null),
    // The roster preview is for signed-in readers: it names people, and a list of names is not something to
    // hand to a crawler even for a public community.
    community.canRead && !anonymous
      ? api<Page<CommunityMemberView>>(`/api/v1/communities/${community.id}/members?limit=8`).catch(
          () => null,
        )
      : Promise.resolve(null),
    // The community's posts. Gated on `canRead` like the other contents rather than requested and allowed to
    // 403, so a restricted community does not issue a guaranteed-failing request on every render.
    community.canRead
      ? loadCommunityTimeline(community.id, anonymous, position)
      : Promise.resolve(null),
    // The composer needs the server's real body limit, so its counter and `maxLength` agree with what the
    // server will actually accept rather than with a number copied into the client.
    api<MetaConfig>('/api/v1/meta/config', { anonymous: true }).catch(() => null),
    // Upcoming events scoped to this community. Same `canRead` gate the server applies.
    community.canRead
      ? api<EventView[]>(`/api/v1/communities/${community.id}/events`, { anonymous })
          .then((items) =>
            anonymous ? items.filter((event) => event.visibility === 'PUBLIC') : items,
          )
          .catch(() => null)
      : Promise.resolve(null),
    // Pinned posts: a bare array, same gate as the timeline, and the same anonymous PUBLIC-only filter.
    community.canRead
      ? api<PostView[]>(`/api/v1/communities/${community.id}/pins`, { anonymous })
          .then((items) => (anonymous ? items.filter((post) => post.audience === 'PUBLIC') : items))
          .catch(() => null)
      : Promise.resolve(null),
  ]);
  const standing = viewerStanding(community);
  /*
   * Pinned posts render first, on the newest page only, and are removed from the timeline below so the same
   * post never appears twice. The "older" cursor still comes from the unfiltered page, so paging is unaffected.
   */
  const posts = postsReceipt?.kind === 'ready' ? postsReceipt.items : null;
  const next = postsReceipt?.kind === 'ready' ? postsReceipt.next : null;
  const pinnedIds = new Set((pins ?? []).map((post) => post.id));
  const exactPinIds = visiblePinIds(pins, community.id);
  const timeline = posts ? posts.filter((post) => !pinnedIds.has(post.id)) : null;
  const showPins = newest && pins !== null && pins.length > 0;
  const composerAuthor =
    viewer.kind === 'signed-in' && standing === 'member' ? viewer.me.userId : undefined;
  const emptyPosts =
    timeline?.length === 0 && !showPins ? (
      <p className="nx-card p-24 text-center text-sm text-text-muted">
        {newest && posts?.length === 0 && !next && pins?.length === 0
          ? t('communities.page.noPosts')
          : t('communities.page.timelinePageEmpty')}
        {newest && posts?.length === 0 && !next && pins?.length === 0 && standing === 'member'
          ? ` ${t('communities.page.beFirst')}`
          : ''}
      </p>
    ) : null;
  const role = roleLabel(community.viewerRole);
  const moderator = canModerate(community);
  const owner = canAdminister(community);
  const quarantineNotice = memberQuarantineNotice(community, viewer);
  const reporterId =
    viewer.kind === 'signed-in' && viewer.me.isSelf === true ? viewer.me.userId : undefined;
  const reportOwner = reporterId ? communityReportOwner(community, reporterId) : null;
  const reportOptions = reportOwner ? await reportReasons() : [];
  const announcementScope: ModerationScope | undefined =
    reporterId &&
    moderator &&
    (community.viewerRole === 'OWNER' || community.viewerRole === 'MODERATOR')
      ? {
          communityId: community.id,
          slug: community.slug,
          viewerId: reporterId,
          viewerRole: community.viewerRole,
        }
      : undefined;

  const structured =
    anonymous && community.visibility === 'PUBLIC' && !community.quarantined
      ? {
          '@context': 'https://schema.org',
          '@type': 'Organization',
          name: community.name,
          url: absoluteUrl(`/c/${community.slug}`),
          ...(community.description ? { description: community.description } : {}),
          ...(community.createdAt ? { foundingDate: community.createdAt } : {}),
        }
      : null;

  return (
    <div className="space-y-24">
      {structured ? <JsonLd data={structured} /> : null}
      {/* ------------------------------------------------------------- header */}

      <header className="nx-card p-16 sm:p-24">
        <div className="flex flex-wrap items-start gap-16">
          <Avatar displayName={community.name} size="lg" />

          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-bold text-text">{community.name}</h1>
            <p className="mt-2 text-xs text-text-muted">
              @{community.slug}
              <span aria-hidden="true"> · </span>
              {t('common.members', { count: community.memberCount })}
              {community.category ? (
                <>
                  <span aria-hidden="true"> · </span>
                  {community.category}
                </>
              ) : null}
              <span aria-hidden="true"> · </span>
              {t('communities.page.created')}{' '}
              <time dateTime={community.createdAt} title={absoluteTime(community.createdAt)}>
                {relativeTime(community.createdAt)}
              </time>
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-6">
              <span
                title={visibilityExplanation(community.visibility)}
                className="rounded-full border border-border px-8 py-2 text-2xs font-medium text-text-muted"
              >
                {visibilityLabel(community.visibility)}
              </span>
              {role ? (
                <span className="rounded-full bg-accent-subtle px-8 py-2 text-2xs font-semibold text-accent-text">
                  {t('communities.page.youAreA', { role: role.toLowerCase() })}
                </span>
              ) : null}
            </div>
          </div>

          {anonymous ? (
            <Link href="/login" className="nx-btn-primary">
              {t('public.signInToJoin')}
            </Link>
          ) : (
            <MembershipButton
              key={
                (viewer.kind === 'signed-in' ? viewer.me.userId : 'anonymous') + ':' + community.id
              }
              community={community}
              viewerId={viewer.kind === 'signed-in' ? viewer.me.userId : undefined}
            />
          )}
        </div>

        {community.description ? (
          <p className="mt-16 whitespace-pre-wrap break-words border-t border-border pt-16 text-sm text-text">
            {community.description}
          </p>
        ) : null}

        {/*
          The visibility sentence, stated in full rather than only as a tooltip. Somebody deciding whether to join
          is the person who most needs it, and a `title` attribute is invisible on touch.
        */}
        <p className="mt-12 text-xs text-text-subtle">
          {visibilityExplanation(community.visibility)}
        </p>

        {reporterId && reportOwner ? (
          <div className="mt-12">
            <ReportDialog
              key={`${reporterId}:${community.id}:${reportOwner}`}
              targetType="COMMUNITY"
              targetId={community.id}
              expectedViewerId={reporterId}
              expectedCommunityOwnerId={reportOwner}
              targetLabel={t('reportHistory.communityTarget')}
              sourceSurface="COMMUNITY_SHELL"
              reasons={reportOptions}
              compact
            />
          </div>
        ) : null}
        {composerAuthor && canInviteCommunity(community) ? (
          <div className="mt-12">
            <CommunityInvitePicker
              key={composerAuthor + ':' + community.id}
              communityId={community.id}
              viewerId={composerAuthor}
            />
          </div>
        ) : null}

        {moderator || owner ? (
          <nav
            aria-label={t('communities.page.management')}
            className="mt-16 flex flex-wrap gap-8 border-t border-border pt-16"
          >
            <Link href={`/c/${community.slug}/members`} className="nx-btn-ghost px-12 text-xs">
              {t('communityModeration.members.title')}
            </Link>
            <Link href={`/c/${community.slug}/moderation`} className="nx-btn-ghost px-12 text-xs">
              {t('communityModeration.title')}
            </Link>
            {owner ? (
              <Link href={`/c/${community.slug}/manage`} className="nx-btn-ghost px-12 text-xs">
                {t('communityManage.title')}
              </Link>
            ) : null}
          </nav>
        ) : null}
      </header>

      {community.quarantined ? (
        <div className="nx-card border-warning bg-warning-subtle p-16">
          <h2 className="text-sm font-semibold text-text">
            {t('communities.page.quarantineTitle')}
          </h2>
          <p className="mt-4 text-xs text-text-muted">
            {/*
              Honest about all three effects, because the member who reads this is often the person who reported
              it and is entitled to know what has and has not happened.
            */}
            {t('communities.page.quarantineBody')}
          </p>
          {quarantineNotice ? (
            <CommunityQuarantineNotice
              notice={quarantineNotice}
              owner={owner && viewer.kind === 'signed-in' && viewer.me.userId === community.ownerId}
              t={t}
            />
          ) : null}
        </div>
      ) : null}

      {community.viewerBanned ? (
        <div className="nx-card border-danger p-16">
          <h2 className="text-sm font-semibold text-text">{t('communities.page.bannedTitle')}</h2>
          <p className="mt-4 text-xs text-text-muted">
            {t('communities.page.bannedBody', { brand: brand.name })}
          </p>
        </div>
      ) : null}

      {/* ------------------------------------------------------------- contents */}

      {community.canRead ? (
        <>
          {/* ------------------------------------------------------------- posts */}

          <section aria-labelledby="posts-heading" className="space-y-8">
            <h2 id="posts-heading" className="text-base font-semibold text-text">
              {t('communities.page.posts')}
            </h2>

            {/*
              The composer is offered to members only. The server refuses a non-member with a 403 and a banned
              account likewise, so offering it more widely would produce a control that fails on submit — worse
              than its absence, because the user has written something by then.
            */}
            {composerAuthor ? (
              <CommunityComposer
                key={`${composerAuthor}:${community.id}:${position.kind === 'legacy' ? position.value : position.kind === 'cursor' ? `cursor:${position.value}` : position.kind === 'invalid' ? 'invalid' : ''}`}
                communityId={community.id}
                authorId={composerAuthor}
                slug={community.slug}
                reviewsPosts={community.postApprovalRequired}
                bodyMaxChars={meta?.postBodyMaxChars ?? 5000}
                newestPageAvailable={newest && timeline !== null}
                canonicalPostIds={[...(posts ?? []).map((post) => post.id), ...pinnedIds]}
                emptyPosts={emptyPosts}
              />
            ) : (
              <p className="text-xs text-text-subtle">
                {anonymous
                  ? t('public.signInToJoin')
                  : standing === 'banned'
                    ? t('communities.page.cannotPost')
                    : t('communities.page.joinToPost')}
              </p>
            )}

            <CommunityPinScope
              scope={announcementScope}
              pinIds={exactPinIds}
              key={`${community.id}:${announcementScope?.viewerId ?? 'reader'}:${announcementScope?.viewerRole ?? 'reader'}`}
            >
              {newest && pins === null ? (
                <p role="alert" className="nx-card p-16 text-xs text-danger">
                  {t('communities.page.pinsError')}
                </p>
              ) : null}
              {showPins ? (
                <div className="space-y-8">
                  <h3 id="pinned-heading" className="text-sm font-semibold text-text">
                    {t('communities.page.pinnedHeading')}
                  </h3>
                  <ul aria-labelledby="pinned-heading" className="space-y-16">
                    {(pins ?? []).map((post) => (
                      <li key={post.id} className="space-y-4">
                        <div className="flex items-center justify-between gap-8">
                          <span className="rounded-full bg-accent-subtle px-8 py-2 text-2xs font-semibold text-accent-text">
                            <span aria-hidden="true">📌 </span>
                            {t('communities.page.pinnedBadge')}
                          </span>
                          {moderator && !anonymous ? (
                            <div className="flex items-start gap-4">
                              {announcementScope &&
                              exactPinIds &&
                              exactLiveCommunityPost(post, community.id) ? (
                                <PinButton
                                  key={`${announcementScope.viewerId}:${post.id}:pinned`}
                                  scope={{ ...announcementScope, postId: post.id, pinned: true }}
                                />
                              ) : null}
                              {!post.isOwn ? (
                                <RemovePostButton
                                  communityId={community.id}
                                  slug={community.slug}
                                  postId={post.id}
                                />
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                        <PostCard post={post} interactive={!anonymous} />
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {posts === null || timeline === null ? (
                <div role="alert" className="nx-card p-16">
                  <p className="text-xs text-danger">
                    {t(
                      postsReceipt?.kind === 'invalid'
                        ? 'communities.page.timelineCursorInvalid'
                        : 'communities.page.postsError',
                    )}
                  </p>
                  {postsReceipt?.kind === 'invalid' ? (
                    <Link
                      href={timelineHref(community.slug)}
                      prefetch={false}
                      className="nx-btn-secondary mt-16"
                    >
                      {t('communities.page.timelineLatest')}
                    </Link>
                  ) : (
                    <RetryFeedButton label={t('common.retry')} />
                  )}
                </div>
              ) : timeline.length === 0 ? (
                composerAuthor ? null : (
                  emptyPosts
                )
              ) : (
                <ul className="space-y-16">
                  {timeline.map((post) => (
                    <li key={post.id} className="space-y-4">
                      {/*
                      Pin is offered to moderators on published posts only — the server refuses a held or
                      scheduled post with a 404, so the control would fail.
                    */}
                      {moderator &&
                      !anonymous &&
                      !post.pendingApproval &&
                      (post.state === undefined || post.state === 'PUBLISHED') ? (
                        <div className="flex items-start justify-end gap-4">
                          {announcementScope &&
                          exactPinIds &&
                          exactLiveCommunityPost(post, community.id) ? (
                            <PinButton
                              key={`${announcementScope.viewerId}:${post.id}:unpinned`}
                              scope={{ ...announcementScope, postId: post.id, pinned: false }}
                            />
                          ) : null}
                          {/*
                          Remove (V1078): a moderator's own post is deleted, not removed — the server requires the
                          moderator to outrank the author — so it is not offered on their own posts.
                        */}
                          {!post.isOwn ? (
                            <RemovePostButton
                              communityId={community.id}
                              slug={community.slug}
                              postId={post.id}
                            />
                          ) : null}
                        </div>
                      ) : null}
                      {/*
                      The ordinary PostCard, reused rather than reimplemented. A community post *is* a post: it
                      reacts, it has comments, it can be reported — and a bespoke card would mean re-deriving
                      every one of those and getting one subtly wrong.
                    */}
                      <PostCard post={post} interactive={!anonymous} />
                    </li>
                  ))}
                </ul>
              )}
            </CommunityPinScope>

            {/* The native cursor anchors a returned wire row even when that row is shown in pins. */}
            {postsReceipt?.kind === 'ready' && (!newest || next) ? (
              <nav
                aria-label={t('communities.page.posts')}
                className="flex flex-wrap justify-center gap-8"
              >
                {!newest ? (
                  <Link
                    href={timelineHref(community.slug)}
                    prefetch={false}
                    className="nx-btn-secondary"
                  >
                    {t('communities.page.timelineLatest')}
                  </Link>
                ) : null}
                {next ? (
                  <Link
                    href={timelineHref(community.slug, next)}
                    prefetch={false}
                    className="nx-btn-secondary"
                  >
                    {t('common.showOlder')}
                  </Link>
                ) : !newest ? (
                  <p className="text-center text-xs text-text-subtle">{t('common.endOfList')}</p>
                ) : null}
              </nav>
            ) : null}
          </section>

          {/* ------------------------------------------------------------- events */}

          <section aria-labelledby="events-heading" className="space-y-8">
            <div className="flex items-center gap-12">
              <h2 id="events-heading" className="text-base font-semibold text-text">
                {t('rail.events')}
              </h2>
              {/* Members only: the server refuses a community event from a non-member or a banned account. */}
              {standing === 'member' ? (
                <Link
                  href={`/events/new?community=${community.id}`}
                  className="nx-btn-ghost ms-auto px-12 text-xs"
                >
                  {t('communities.page.createEvent')}
                </Link>
              ) : null}
            </div>

            {events === null ? (
              <p role="alert" className="nx-card p-16 text-xs text-danger">
                {t('communities.page.eventsError')}
              </p>
            ) : events.length === 0 ? (
              <p className="nx-card p-24 text-center text-sm text-text-muted">
                {t('rail.noEvents')}
              </p>
            ) : (
              <ul className="space-y-8">
                {events.map((event) => (
                  <li key={event.id}>
                    <EventCard event={event} />
                  </li>
                ))}
              </ul>
            )}
          </section>

          <CommunityAnnouncementScope
            scope={announcementScope}
            key={`${community.id}:${announcementScope?.viewerId ?? 'reader'}:${announcementScope?.viewerRole ?? 'reader'}`}
          >
            <section aria-labelledby="announcements-heading" className="space-y-8">
              <div className="flex items-center gap-12">
                <h2 id="announcements-heading" className="text-base font-semibold text-text">
                  {t('communities.page.announcements')}
                </h2>
              </div>

              {/*
              Announcements are no longer the community's only content surface — posts exist now — so this says
              what distinguishes them rather than apologising for the absence of posting.
            */}
              <p className="text-xs text-text-subtle">{t('communities.page.announcementsIntro')}</p>

              {announcementScope && announcements !== null ? (
                <AnnouncementComposer scope={announcementScope} />
              ) : null}

              {announcements === null ? (
                <p role="alert" className="nx-card p-16 text-xs text-danger">
                  {t('communities.page.announcementsError')}
                </p>
              ) : announcements.length === 0 ? (
                <p className="nx-card p-24 text-center text-sm text-text-muted">
                  {t('communities.page.noAnnouncements')}
                </p>
              ) : (
                <ul className="space-y-8">
                  {announcements.map((announcement) => (
                    <li key={announcement.id} className="nx-card p-16">
                      <div className="flex items-baseline gap-8">
                        <p className="text-xs font-semibold text-text">
                          {announcement.createdByHandle ? (
                            <Link
                              href={`/u/${announcement.createdByHandle}`}
                              className="nx-focusable rounded-sm hover:underline"
                            >
                              @{announcement.createdByHandle}
                            </Link>
                          ) : (
                            t('communities.page.aModerator')
                          )}
                        </p>
                        <time
                          dateTime={announcement.createdAt}
                          title={absoluteTime(announcement.createdAt)}
                          className="ms-auto shrink-0 text-2xs text-text-subtle"
                        >
                          {relativeTime(announcement.createdAt)}
                        </time>
                      </div>

                      {/*
                      Rendered as text, never markup — it is moderator-supplied input and the server does not
                      sanitise it into HTML. `whitespace-pre-wrap` keeps the line breaks they typed.
                    */}
                      <p className="mt-8 whitespace-pre-wrap break-words text-sm text-text">
                        {announcement.body}
                      </p>

                      {/*
                      `pinnedUntil` is a prominence hint, not a filter — the server does not remove expired pins
                      from this list, so it is labelled rather than acted on. Treating it as a filter would hide
                      announcements the server intended to return.
                    */}
                      {announcement.pinnedUntil ? (
                        <p className="mt-6 text-2xs text-text-subtle">
                          {t('communities.page.pinnedUntil')}{' '}
                          <time dateTime={announcement.pinnedUntil}>
                            {absoluteTime(announcement.pinnedUntil)}
                          </time>
                        </p>
                      ) : null}

                      {announcementScope ? (
                        <AnnouncementActions
                          scope={announcementScope}
                          selected={announcementSelection(announcement)}
                        />
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </CommunityAnnouncementScope>

          {/* ------------------------------------------------------------- members preview */}

          {roster && roster.items.length > 0 ? (
            <section aria-labelledby="members-heading" className="space-y-8">
              <div className="flex items-center gap-12">
                <h2 id="members-heading" className="text-base font-semibold text-text">
                  {t('communityModeration.members.title')}
                </h2>
                <Link
                  href={`/c/${community.slug}/members`}
                  className="nx-btn-ghost ms-auto px-12 text-xs"
                >
                  {t('common.seeAll')}
                </Link>
              </div>
              <ul className="nx-card divide-y divide-border">
                {roster.items.map((member) => (
                  <li key={member.userId} className="flex items-center gap-12 p-12">
                    <Avatar displayName={member.displayName ?? member.handle ?? '?'} size="sm" />
                    <div className="min-w-0 flex-1">
                      {member.handle ? (
                        <Link
                          href={`/u/${member.handle}`}
                          className="nx-focusable block truncate rounded-sm text-sm font-medium text-text hover:underline"
                        >
                          {member.displayName ?? `@${member.handle}`}
                        </Link>
                      ) : (
                        <span className="block truncate text-sm font-medium text-text-muted">
                          {t('communityModeration.members.accountUnavailable')}
                        </span>
                      )}
                      <p className="truncate text-xs text-text-muted">
                        {member.handle ? `@${member.handle}` : null}
                        {member.role !== 'MEMBER' ? (
                          <>
                            {member.handle ? <span aria-hidden="true"> · </span> : null}
                            {roleLabel(member.role)}
                          </>
                        ) : null}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      ) : (
        /*
         * The restricted case. Reached only for a `RESTRICTED` community the viewer is not in, or a quarantined
         * `PUBLIC` one — `PRIVATE` never gets here because the fetch above already 404'd.
         *
         * This is an explanation rather than an error, because nothing has gone wrong: the community is
         * deliberately showing its shell. Saying which parts are hidden is what makes the join button make sense.
         */
        <section aria-labelledby="restricted-heading" className="nx-card p-24 text-center">
          <h2 id="restricted-heading" className="text-base font-semibold text-text">
            {t('communities.page.membersOnly')}
          </h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            {community.quarantined
              ? t('communities.page.restrictedQuarantined')
              : t('communities.page.restricted')}
          </p>
        </section>
      )}

      {/* ------------------------------------------------------------- rules */}

      <section aria-labelledby="rules-heading" className="space-y-8">
        <h2 id="rules-heading" className="text-base font-semibold text-text">
          {t('communityManage.rules.title')}
        </h2>

        {rules === null ? (
          <p role="alert" className="nx-card p-16 text-xs text-danger">
            {t('communities.page.rulesError')}
          </p>
        ) : rules.length === 0 ? (
          <p className="nx-card p-24 text-center text-sm text-text-muted">
            {t('communities.page.noRules')}
          </p>
        ) : (
          /*
           * `sortOrder` is rendered, never the array index.
           *
           * Removing a rule does not renumber the others, deliberately: past moderation decisions cite rules by
           * position, so renumbering would make a decision that said "removed under rule 3" point at a different
           * rule. Gaps in the numbering are therefore expected and correct, and an <ol> with its own counter would
           * quietly contradict the server. Hence a <ul> with explicit numbers.
           */
          <ul className="nx-card divide-y divide-border">
            {rules.map((rule) => (
              <li key={rule.id} className="flex gap-12 p-16">
                <span
                  aria-hidden="true"
                  className="shrink-0 text-sm font-semibold tabular-nums text-text-subtle"
                >
                  {rule.sortOrder}.
                </span>
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-text">
                    <span className="sr-only">
                      {t('communityManage.rules.ruleLabel', { number: rule.sortOrder })}{' '}
                    </span>
                    {rule.title}
                  </h3>
                  {rule.description ? (
                    <p className="mt-4 whitespace-pre-wrap break-words text-xs text-text-muted">
                      {rule.description}
                    </p>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {standing === 'joinable' && community.approvalRequired ? (
        <p className="text-xs text-text-subtle">
          {/*
            Said before the click rather than after, because somebody who expects "Ask to join" to grant access
            immediately will read the resulting silence as a bug.

            Scoped carefully to what is certainly true. A *denial* is deliberately silent — the server publishes no
            event for it, on the reasoning that a denial notification turns a quiet "no" into a prompt to try again
            from another account. An approval does publish `MemberJoined`, and whether that becomes a notification
            is the `notifications` module's decision, not something this page can assert. So this promises nothing
            about approval and is explicit only about the case that is guaranteed.
          */}
          {t('communities.page.reviewNotice')}
        </p>
      ) : null}
    </div>
  );
}
