import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { brand } from '@nexora/design-tokens';
import { api, ApiError } from '@/lib/api';
import type {
  Page,
  PostView,
  ProfileViewWithLinks,
  ProfileView,
  RelationshipResponse,
} from '@/lib/types';
import { formatBirthday, isValidProfileUrl, linkDisplay } from '@/lib/profile-links';
import { absoluteTime, compactCount, relativeTime } from '@/lib/format';
import { getViewer } from '@/lib/viewer';
import { NOINDEX, absoluteUrl, describe, profileIndexable, publicMetadata } from '@/lib/seo';
import { getFormatLocale, getT } from '@/i18n/server';
import type { MessageKey } from '@/i18n/translate';
import { JsonLd } from '@/app/JsonLd';
import { Avatar } from '@/app/(app)/Avatar';
import { ProfileTimelineRows } from './ProfileTimelineRows';
import {
  friendRequestProjection,
  isGraphRelationship,
  relationshipActionKey,
} from '@/lib/graph-relationship';
import { readViewerMetadata } from '@/lib/viewer-metadata';
import { ProfileActions } from './ProfileActions';
import { ProfileCommunities } from './ProfileCommunities';
import { ProfileReels } from './ProfileReels';
import { TrackProfileViewed } from '@/app/_analytics/TrackEvent';
import { reportReasons } from '@/app/(app)/report-actions';
import { HighlightsRow } from '@/app/_stories/HighlightsRow';
import type { StoryHighlightView } from '@/lib/types';

/**
 * A profile.
 *
 * <h2>This route existed as a link before it existed as a page</h2>
 * `(app)/layout.tsx` builds a "Profile" nav entry pointing here, `PostCard` links every author here,
 * and `PostBody` links every resolved mention here. All of those 404'd. That is the reason this is the
 * first screen built after the feed rather than a later nicety.
 *
 * <h2>Fields absent from the response were withheld, not empty</h2>
 * `ProfileView` returns `null` for a field the viewer may not see *and* for one that was never filled
 * in, deliberately indistinguishable — a "hidden" marker would tell a stranger the field has a value
 * worth hiding. So this page renders absent fields as absent and never as "Not shown".
 *
 * The counts follow the same rule with one difference that matters: they are `null` rather than `0`
 * when the corresponding list is not visible, so rendering `?? 0` would turn a withheld count into the
 * factual claim "0 followers". They are omitted instead.
 */

const PAGE_SIZE = 20;
const timelineUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
type PostsPosition =
  | { kind: 'latest' }
  | { kind: 'legacy' | 'cursor'; value: string }
  | { kind: 'invalid' };
type TimelineResult = { page: Page<PostView> | null; nextHref?: string; invalid?: boolean };
function timelineInstant(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(value);
  if (!match?.[1]) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== match[1]) return null;
  return `${match[1]}.${(match[2] ?? '').padEnd(9, '0')}`;
}
function postsPosition(before: unknown, cursor: unknown, genericCursor: unknown): PostsPosition {
  if (cursor !== undefined && (before !== undefined || genericCursor !== undefined))
    return { kind: 'invalid' };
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
function postsHref(handle: string, pos?: PostsPosition): string {
  return `/u/${encodeURIComponent(handle)}${pos?.kind === 'legacy' || pos?.kind === 'cursor' ? `?${pos.kind === 'legacy' ? 'before' : 'postsCursor'}=${encodeURIComponent(pos.value)}` : ''}`;
}
function exactAuthorByline(post: PostView, userId: string): boolean {
  if (post.authorId != null)
    return (
      post.authorId === userId &&
      post.authorPage == null &&
      (post.authorHandle == null || typeof post.authorHandle === 'string') &&
      (post.authorDisplayName == null || typeof post.authorDisplayName === 'string')
    );
  // The native operator is withheld even when the Page projection itself is absent. Never infer
  // author identity from the requested profile or inject an account byline for either shape.
  if (post.authorHandle != null || post.authorDisplayName != null) return false;
  if (post.authorPage == null) return true;
  const page = post.authorPage;
  return (
    typeof page.pageId === 'string' &&
    timelineUuid.test(page.pageId) &&
    typeof page.slug === 'string' &&
    /^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$/.test(page.slug) &&
    typeof page.name === 'string' &&
    typeof page.verified === 'boolean' &&
    (page.avatarMediaId == null ||
      (typeof page.avatarMediaId === 'string' && timelineUuid.test(page.avatarMediaId)))
  );
}
async function loadPosts(
  userId: string,
  handle: string,
  position: PostsPosition,
  anonymous: boolean,
  expectedOwn: boolean | undefined,
): Promise<TimelineResult> {
  if (position.kind === 'invalid') return { page: null, invalid: true };
  try {
    if (position.kind === 'legacy') {
      const rows = await api<PostView[]>(
        `/api/v1/posts/by/${userId}?limit=${PAGE_SIZE}&before=${encodeURIComponent(position.value)}`,
        { anonymous },
      );
      if (!Array.isArray(rows)) return { page: null };
      const items = anonymous ? rows.filter((post) => post.audience === 'PUBLIC') : rows;
      const tail = items.length === PAGE_SIZE ? items.at(-1)?.createdAt : undefined;
      return {
        page: { items },
        nextHref:
          tail && timelineInstant(tail) && tail !== position.value
            ? postsHref(handle, { kind: 'legacy', value: tail })
            : undefined,
      };
    }
    if (!timelineUuid.test(userId) || expectedOwn === undefined) return { page: null };
    const query = new URLSearchParams({ limit: String(PAGE_SIZE) });
    if (position.kind === 'cursor') query.set('cursor', position.value);
    const page = await api<Page<PostView> & { empty?: boolean }>(
      `/api/v1/posts/by/${userId}/page?${query}`,
      { anonymous, expectedStatus: 200, noRetry: true, rejectRedirect: true },
    );
    if (
      !page ||
      !Array.isArray(page.items) ||
      page.items.length > PAGE_SIZE ||
      page.totalCount !== null ||
      page.empty !== (page.items.length === 0) ||
      !(
        page.nextCursor === null ||
        (typeof page.nextCursor === 'string' &&
          page.nextCursor.trim() !== '' &&
          page.items.length > 0 &&
          (position.kind !== 'cursor' || page.nextCursor !== position.value))
      )
    )
      return { page: null };
    const ids = new Set<string>();
    let previous: { when: string; id: string } | undefined;
    for (const post of page.items) {
      if (
        !post ||
        typeof post.id !== 'string' ||
        !timelineUuid.test(post.id) ||
        ids.has(post.id) ||
        post.isOwn !== expectedOwn ||
        post.state !== 'PUBLISHED' ||
        post.pendingApproval !== false ||
        post.archivedAt != null ||
        !['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS', 'PRIVATE', 'CUSTOM'].includes(
          post.audience,
        ) ||
        (anonymous && post.audience !== 'PUBLIC') ||
        !exactAuthorByline(post, userId)
      )
        return { page: null };
      const when = timelineInstant(post.createdAt);
      if (
        !when ||
        /[1-9]/.test(when.slice(-3)) ||
        (previous && (when > previous.when || (when === previous.when && post.id >= previous.id)))
      )
        return { page: null };
      ids.add(post.id);
      previous = { when, id: post.id };
    }
    return {
      page,
      nextHref:
        page.nextCursor === null
          ? undefined
          : postsHref(handle, { kind: 'cursor', value: page.nextCursor }),
    };
  } catch (error) {
    return {
      page: null,
      invalid:
        position.kind !== 'legacy' &&
        error instanceof ApiError &&
        error.status === 400 &&
        error.code === 'INVALID_CURSOR',
    };
  }
}

/**
 * The profile's tabs. Posts uses the author's signed timeline (legacy explicit `before` bookmarks remain). Media and Tagged are
 * `GET /posts/by/{id}/media` and `GET /posts/tagged/{id}`, which return a cursor `Page` — so each tab pages by
 * its own envelope rather than one pretending to be the other.
 */
const PROFILE_TABS = [
  { key: 'posts', label: 'profile.tabPosts' },
  { key: 'media', label: 'profile.tabMedia' },
  { key: 'tagged', label: 'profile.tabTagged' },
  // The creator's short videos as a grid (`GET /shortvideos/users/{id}`); ProfileReels reads it.
  { key: 'reels', label: 'reels.tab' },
  { key: 'communities', label: 'profile.tabCommunities' },
] as const satisfies readonly { key: string; label: MessageKey }[];
type ProfileTab = (typeof PROFILE_TABS)[number]['key'];

/**
 * One tab's posts, as a `Page` whatever the endpoint's envelope, or null when the read failed.
 *
 * Belt and braces for the anonymous render: only PUBLIC posts are ever drawn for a stranger, even if the API were
 * to return something else.
 */
async function loadTab(
  tab: ProfileTab,
  userId: string,
  { cursor, anonymous }: { cursor?: string; anonymous: boolean },
): Promise<Page<PostView> | null> {
  try {
    const query = `limit=${PAGE_SIZE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const page =
      tab === 'media'
        ? await api<Page<PostView>>(`/api/v1/posts/by/${userId}/media?${query}`, { anonymous })
        : await api<Page<PostView>>(`/api/v1/posts/tagged/${userId}?${query}`, { anonymous });
    return anonymous
      ? { ...page, items: page.items.filter((post) => post.audience === 'PUBLIC') }
      : page;
  } catch {
    return null;
  }
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ handle: string }>;
}): Promise<Metadata> {
  const [{ handle }, t] = await Promise.all([params, getT()]);

  // Never let an anonymous SEO read bypass a signed-in viewer's current profile gate.
  const { seen, publicRecord: publicProfile } = await readViewerMetadata(
    (anonymous) => api<ProfileView>(`/api/v1/users/${encodeURIComponent(handle)}`, { anonymous }),
    (record) => record.userId,
  );
  if (!publicProfile?.handle) {
    // A permitted non-public view may have a useful tab title, but no indexable description.
    // A denied or unavailable recipient gets a neutral title and no public metadata.
    return {
      title: seen?.displayName
        ? `${seen.displayName} (@${seen.handle ?? handle})`
        : t('nav.profile'),
      robots: NOINDEX,
    };
  }

  const canonicalHandle = publicProfile.handle;
  const name = publicProfile.displayName ?? `@${canonicalHandle}`;
  return publicMetadata({
    title: publicProfile.displayName
      ? `${publicProfile.displayName} (@${canonicalHandle})`
      : `@${canonicalHandle}`,
    description:
      describe(publicProfile.bio) ??
      t('profile.publicPage.metaDescription', { name, brand: brand.name }),
    path: `/u/${canonicalHandle}`,
    type: 'profile',
    indexable: profileIndexable(publicProfile),
  });
}

export default async function ProfilePage({
  params,
  searchParams,
}: {
  params: Promise<{ handle: string }>;
  searchParams: Promise<{
    before?: string | string[];
    tab?: string;
    cursor?: string;
    postsCursor?: string | string[];
  }>;
}) {
  const { handle } = await params;
  const { before, tab: requestedTab, cursor, postsCursor } = await searchParams;
  const position = postsPosition(before, postsCursor, cursor);
  const tab: ProfileTab =
    PROFILE_TABS.find((candidate) => candidate.key === requestedTab)?.key ?? 'posts';
  const [viewer, t, formatLocale] = await Promise.all([getViewer(), getT(), getFormatLocale()]);
  // Anybody without a live session reads with no credentials at all, so an anonymous render can only ever
  // contain what the API gives a stranger. A lapsed cookie would otherwise turn every read into a 401.
  const anonymous = viewer.kind !== 'signed-in';

  let profile: ProfileViewWithLinks;
  try {
    profile = await api<ProfileViewWithLinks>(`/api/v1/users/${encodeURIComponent(handle)}`, {
      anonymous,
    });
  } catch (caught) {
    if (caught instanceof ApiError && caught.status === 404) {
      // 404 covers "no such account", "deactivated", and "blocked in either direction" — the server
      // makes them indistinguishable on purpose, so this page must not try to tell them apart either.
      notFound();
    }
    throw caught;
  }

  // `userId` is optional in the generated type because springdoc cannot infer non-nullability from a
  // Java record. It is always sent, but every call below is keyed by it, so it is narrowed once here
  // rather than asserted at six call sites.
  const userId = profile.userId;
  if (!userId) {
    notFound();
  }

  const isSelf = profile.isSelf === true;
  const displayName = profile.displayName ?? handle;

  /*
   * Everything below is fetched in parallel and every one of them is allowed to fail without taking
   * the page down. That is not defensive padding: each has a real refusal mode.
   *
   *   `relationship` is gated by profile visibility and 403s on a graph the viewer cannot read.
   *   The friend-request lists are only readable for one's own account.
   *   The timeline is gated per post and can legitimately come back empty.
   */
  const [relationship, timelineResult, reasons, highlights] = await Promise.all([
    isSelf || anonymous
      ? Promise.resolve(null)
      : api<RelationshipResponse>(`/api/v1/graph/relationship/${userId}`).catch(() => null),
    // The Communities and Reels tabs are not post lists; ProfileCommunities / ProfileReels read them below.
    tab === 'communities' || tab === 'reels'
      ? Promise.resolve(null)
      : tab === 'posts'
        ? loadPosts(
            userId,
            handle,
            position,
            anonymous,
            anonymous
              ? false
              : viewer.kind === 'signed-in' &&
                  typeof viewer.me.userId === 'string' &&
                  timelineUuid.test(viewer.me.userId)
                ? viewer.me.userId === userId
                : undefined,
          )
        : loadTab(tab, userId, { cursor, anonymous }).then((page): TimelineResult => ({ page })),
    isSelf || anonymous ? Promise.resolve([]) : reportReasons(),
    /*
     * Highlights are story content, and stories are never anonymous — so a stranger's render skips the read
     * entirely (`undefined`: no row). A failed read is `null`, which the row renders as an error with a retry
     * rather than silently dropping, because "has no highlights" and "could not load them" are different.
     */
    anonymous
      ? Promise.resolve(undefined)
      : api<StoryHighlightView[]>(`/api/v1/stories/users/${userId}/highlights`).catch(() => null),
  ]);

  // The current relationship read explicitly projects the viewer's own outgoing request.
  // Keep the old profile ID fallback only when both additive fields are absent; an incoming
  // request still requires its own profile receipt and cannot be inferred from outgoing state.
  const friendRequests = friendRequestProjection(relationship, profile);

  const timeline = timelineResult?.page ?? null;
  const posts = timeline?.items ?? [];
  const olderHref =
    tab === 'posts'
      ? timelineResult?.nextHref
      : timeline?.nextCursor
        ? `/u/${handle}?tab=${tab}&cursor=${encodeURIComponent(timeline.nextCursor)}`
        : undefined;
  const paged = tab === 'posts' ? position.kind !== 'latest' : Boolean(cursor);
  // V1074: the links list; a server that predates it still sends the single website.
  const profileLinks =
    profile.links && profile.links.length > 0
      ? profile.links
      : profile.websiteUrl && isValidProfileUrl(profile.websiteUrl)
        ? [{ url: profile.websiteUrl }]
        : [];
  // Present only when the server's gate admitted this viewer. On a self-read it always carries the year, so the
  // owner is shown what others see: the year only if they chose to show it.
  const birthday =
    profile.birthday && isSelf && profile.showBirthYear !== true
      ? { month: profile.birthday.month, day: profile.birthday.day }
      : profile.birthday;

  const detailRows = [
    profile.pronouns ? { label: t('profile.publicPage.pronouns'), value: profile.pronouns } : null,
    profile.locationText
      ? { label: t('profile.publicPage.location'), value: profile.locationText }
      : null,
    profile.workplace ? { label: t('profile.publicPage.work'), value: profile.workplace } : null,
    profile.education
      ? { label: t('profile.publicPage.education'), value: profile.education }
      : null,
    birthday
      ? { label: t('profile.publicPage.birthday'), value: formatBirthday(birthday, formatLocale) }
      : null,
  ].filter((row): row is { label: string; value: string } => row !== null);

  const coverRenditions = profile.cover?.status === 'READY' ? (profile.cover.renditions ?? []) : [];
  const coverImage =
    coverRenditions.find((rendition) => rendition.variant === 'LARGE')?.url ??
    coverRenditions.find((rendition) => rendition.variant === 'MEDIUM')?.url ??
    coverRenditions[coverRenditions.length - 1]?.url;

  // Structured data only for a profile that has opted into search, built from the anonymous-safe fields.
  const structured =
    anonymous && profileIndexable(profile)
      ? {
          '@context': 'https://schema.org',
          '@type': 'ProfilePage',
          url: absoluteUrl(`/u/${profile.handle ?? handle}`),
          ...(profile.joinedAt ? { dateCreated: profile.joinedAt } : {}),
          mainEntity: {
            '@type': 'Person',
            name: displayName,
            alternateName: `@${profile.handle ?? handle}`,
            identifier: profile.userId,
            ...(profile.bio ? { description: profile.bio } : {}),
            ...(profileLinks.length > 0 ? { sameAs: profileLinks.map((link) => link.url) } : {}),
          },
        }
      : null;

  return (
    <div className="space-y-16">
      {structured ? <JsonLd data={structured} /> : null}
      {anonymous ? null : <TrackProfileViewed targetUserId={userId} isOwn={isSelf} />}
      <header className="nx-card overflow-hidden">
        {/*
          The cover as a background image (decorative, so no alt), or a flat tinted band when there is none
          or it is still processing. Signed URLs expire in minutes, which is fine for a page rendered per
          request.
        */}
        <div
          aria-hidden="true"
          className="h-64 bg-accent-subtle bg-cover bg-center sm:h-96"
          style={coverImage ? { backgroundImage: `url("${coverImage}")` } : undefined}
        />

        <div className="p-16 sm:p-24">
          <div className="-mt-40 flex flex-wrap items-end justify-between gap-16 sm:-mt-48">
            <Avatar
              displayName={displayName}
              size="xl"
              className="ring-4 ring-surface"
              image={profile.avatar}
            />

            {anonymous ? (
              // A real destination, not a disabled Follow button: following needs an account.
              <Link href="/login" className="nx-btn-secondary">
                {t('public.signInToFollow')}
              </Link>
            ) : isSelf ? (
              <div className="flex flex-wrap gap-8">
                <Link href="/settings/profile" className="nx-btn-secondary">
                  {t('profile.publicPage.edit')}
                </Link>
                {viewer.kind === 'signed-in' &&
                viewer.me.userId === userId &&
                timelineUuid.test(userId) ? (
                  <a href="/profile/insights" className="nx-btn-secondary">
                    {t('profile.insights.title')}
                  </a>
                ) : null}
              </div>
            ) : (
              <ProfileActions
                key={relationshipActionKey(
                  viewer.kind === 'signed-in' ? viewer.me.userId : undefined,
                  userId,
                )}
                targetId={userId}
                viewerId={viewer.kind === 'signed-in' ? viewer.me.userId : undefined}
                relationshipAvailable={
                  viewer.kind === 'signed-in' &&
                  typeof viewer.me.userId === 'string' &&
                  isGraphRelationship(relationship) &&
                  friendRequests !== null
                }
                handle={handle}
                displayName={displayName}
                relationshipLabel={profile.relationshipLabel ?? 'NONE'}
                following={relationship?.following ?? false}
                followPending={relationship?.followPending}
                friends={relationship?.friends ?? false}
                closeFriend={relationship?.closeFriend ?? false}
                muted={relationship?.muted ?? false}
                outgoingRequestId={friendRequests?.outgoingRequestId}
                incomingRequestId={friendRequests?.incomingRequestId}
                /*
                 * `profile.canMessage` is deliberately not passed. It reports whether the target's
                 * WHO_CAN_MESSAGE admits the viewer, and a message it does not admit is queued as a
                 * message request rather than refused — so gating the button on it would make first
                 * contact impossible and would tell the sender they had been filtered. See the Message
                 * button in ProfileActions.
                 */
                reasons={reasons}
              />
            )}
          </div>

          <div className="mt-16">
            <h1 className="flex items-center gap-8 text-2xl">
              {displayName}
              {profile.verified ? (
                // A real flag from the server, not a decoration. `title` plus an sr-only label so the
                // badge is not a mystery glyph to a screen reader.
                <span
                  title={t('common.verified')}
                  className="rounded-full bg-accent px-8 py-2 text-2xs font-semibold text-text-on-accent"
                >
                  <span aria-hidden="true">✓</span>
                  <span className="sr-only">{t('common.verified')}</span>
                </span>
              ) : null}
            </h1>
            <p className="text-sm text-text-muted">@{handle}</p>
          </div>

          {profile.bio ? (
            <p className="mt-12 whitespace-pre-wrap text-base text-text">{profile.bio}</p>
          ) : null}

          {profileLinks.length > 0 ? (
            <ul
              aria-label={t('profile.publicPage.links')}
              className="mt-12 flex flex-wrap gap-x-16 gap-y-4 text-sm"
            >
              {profileLinks.map((link) => (
                <li key={link.url}>
                  <a
                    href={link.url}
                    // ugc + nofollow: a user-supplied link must not pass ranking signal, and noreferrer
                    // keeps the profile URL out of the destination's referer log.
                    rel="noopener noreferrer nofollow ugc"
                    target="_blank"
                    className="nx-focusable inline-flex min-h-[44px] items-center rounded-sm text-accent-text underline decoration-border-strong underline-offset-2 hover:decoration-accent"
                  >
                    {/* The label, or the address with its scheme stripped for display; the href keeps it. */}
                    {linkDisplay(link)}
                  </a>
                </li>
              ))}
            </ul>
          ) : null}

          {detailRows.length > 0 ? (
            <dl className="mt-12 flex flex-wrap gap-x-16 gap-y-4 text-sm text-text-muted">
              {detailRows.map((row) => (
                <div key={row.label} className="flex gap-4">
                  <dt className="font-medium">{row.label}:</dt>
                  <dd>{row.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}

          {/*
            Counts. Each is rendered only when the server sent it — a withheld count is null, and
            `?? 0` here would turn "you may not see this" into the assertion "0 followers".

            Followers and following link to their lists; friends does too. Each of those pages can
            still refuse with its own 403, because list visibility is a *separate* setting from count
            visibility: somebody can legitimately publish the number and keep the names private.
          */}
          <ul className="mt-16 flex flex-wrap gap-16 border-t border-border pt-16 text-sm">
            {profile.followerCount !== undefined && profile.followerCount !== null ? (
              <li>
                <Link
                  href={anonymous ? '/login' : `/u/${handle}/followers`}
                  className="nx-focusable rounded-sm hover:underline"
                >
                  <span className="font-semibold text-text">
                    {compactCount(profile.followerCount)}
                  </span>{' '}
                  <span className="text-text-muted">
                    {t('profile.publicPage.followers', { count: profile.followerCount })}
                  </span>
                </Link>
              </li>
            ) : null}

            {profile.followingCount !== undefined && profile.followingCount !== null ? (
              <li>
                <Link
                  href={anonymous ? '/login' : `/u/${handle}/following`}
                  className="nx-focusable rounded-sm hover:underline"
                >
                  <span className="font-semibold text-text">
                    {compactCount(profile.followingCount)}
                  </span>{' '}
                  <span className="text-text-muted">{t('profile.publicPage.following')}</span>
                </Link>
              </li>
            ) : null}

            {profile.friendCount !== undefined && profile.friendCount !== null ? (
              <li>
                <Link
                  href={anonymous ? '/login' : `/u/${handle}/friends`}
                  className="nx-focusable rounded-sm hover:underline"
                >
                  <span className="font-semibold text-text">
                    {compactCount(profile.friendCount)}
                  </span>{' '}
                  <span className="text-text-muted">
                    {t('profile.publicPage.friends', { count: profile.friendCount })}
                  </span>
                </Link>
              </li>
            ) : null}

            {profile.joinedAt ? (
              <li className="text-text-muted">
                {t('profile.publicPage.joined')}{' '}
                <time dateTime={profile.joinedAt} title={absoluteTime(profile.joinedAt)}>
                  {relativeTime(profile.joinedAt)}
                </time>
              </li>
            ) : null}
          </ul>
        </div>
      </header>

      {highlights !== undefined ? (
        <HighlightsRow highlights={highlights} isSelf={isSelf} retryHref={`/u/${handle}`} />
      ) : null}

      {/* These are server-rendered routes with different query strings. Use native
          navigation so switching tabs does not depend on App Router prefetch state. */}
      <nav aria-label={t('profile.tabsLabel')} className="flex gap-4 border-b border-border">
        {PROFILE_TABS.map((candidate) => {
          const active = candidate.key === tab;
          return (
            <a
              key={candidate.key}
              href={
                candidate.key === 'posts' ? `/u/${handle}` : `/u/${handle}?tab=${candidate.key}`
              }
              aria-current={active ? 'page' : undefined}
              className={`nx-focusable -mb-1 flex min-h-tap items-center rounded-t-md border-b-2 px-16 text-sm font-medium transition-colors duration-fast ${
                active
                  ? 'border-accent text-text'
                  : 'border-transparent text-text-muted hover:text-text'
              }`}
            >
              {t(candidate.label)}
            </a>
          );
        })}
      </nav>

      {tab === 'reels' ? (
        <section aria-labelledby="profile-reels">
          <h2 id="profile-reels" className="sr-only">
            {t('reels.tab')}
          </h2>
          <ProfileReels userId={userId} handle={handle} anonymous={anonymous} cursor={cursor} />
        </section>
      ) : tab === 'communities' ? (
        <section aria-labelledby="profile-communities">
          <h2 id="profile-communities" className="sr-only">
            {t('profile.tabCommunities')}
          </h2>
          <ProfileCommunities
            userId={userId}
            handle={handle}
            isSelf={isSelf}
            anonymous={anonymous}
            cursor={cursor}
          />
        </section>
      ) : (
        <section aria-labelledby="profile-posts">
          <h2 id="profile-posts" className="sr-only">
            {t(
              PROFILE_TABS.find((candidate) => candidate.key === tab)?.label ?? 'profile.tabPosts',
            )}
          </h2>

          {timeline === null ? (
            <div role="alert" className="nx-card p-24 text-center">
              <p className="text-base text-text">
                {t(
                  tab === 'posts' && timelineResult?.invalid
                    ? 'profile.publicPage.postsCursorInvalid'
                    : 'profile.loadError',
                )}
              </p>
              {tab === 'posts' ? (
                <a
                  href={postsHref(handle, timelineResult?.invalid ? undefined : position)}
                  className="nx-btn-secondary mt-16"
                >
                  {t(timelineResult?.invalid ? 'profile.publicPage.postsLatest' : 'common.retry')}
                </a>
              ) : (
                <Link href={`/u/${handle}?tab=${tab}`} className="nx-btn-secondary mt-16">
                  {t('common.retry')}
                </Link>
              )}
            </div>
          ) : null}

          {tab === 'posts' && timeline !== null && paged ? (
            <a href={postsHref(handle)} className="nx-btn-secondary mb-16">
              {t('profile.publicPage.postsLatest')}
            </a>
          ) : null}
          <ProfileTimelineRows
            posts={posts}
            available={timeline !== null}
            tab={tab}
            olderHref={olderHref}
            paged={paged}
            isSelf={isSelf}
            anonymous={anonymous}
            handle={handle}
            t={t}
          />
        </section>
      )}
    </div>
  );
}
