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
import { PostCard } from '@/app/(app)/PostCard';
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

/**
 * The profile's tabs. Posts is the author timeline (a bare array, paged by `before`); Media and Tagged are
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
  { before, cursor, anonymous }: { before?: string; cursor?: string; anonymous: boolean },
): Promise<Page<PostView> | null> {
  try {
    let page: Page<PostView>;
    if (tab === 'posts') {
      const query = `limit=${PAGE_SIZE}${before ? `&before=${encodeURIComponent(before)}` : ''}`;
      page = { items: await api<PostView[]>(`/api/v1/posts/by/${userId}?${query}`, { anonymous }) };
    } else {
      const query = `limit=${PAGE_SIZE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      page =
        tab === 'media'
          ? await api<Page<PostView>>(`/api/v1/posts/by/${userId}/media?${query}`, { anonymous })
          : await api<Page<PostView>>(`/api/v1/posts/tagged/${userId}?${query}`, { anonymous });
    }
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

  /*
   * Metadata is built from an *anonymous* read, always — never from the viewer's own session.
   *
   * A title, description and OpenGraph card are publication: they end up in link previews, chat unfurls and
   * crawler caches that outlive this request. Reading them with a friend's session would put a friends-only
   * bio into a preview anyone can see. The anonymous read returns exactly what a stranger may see (and 404s a
   * profile that is not public at all), so whatever it yields is safe to describe.
   */
  const publicProfile = await api<ProfileView>(`/api/v1/users/${encodeURIComponent(handle)}`, {
    anonymous: true,
  }).catch(() => null);

  if (!publicProfile?.handle) {
    // Not public. A signed-in reader who can see it still gets a sensible tab title, but nothing else, and the
    // page is never indexable. An unavailable profile gets a neutral title rather than one built from the
    // requested handle, which would confirm the handle to a crawler.
    const viewer = await getViewer().catch(() => null);
    const seen =
      viewer?.kind === 'signed-in'
        ? await api<ProfileView>(`/api/v1/users/${encodeURIComponent(handle)}`).catch(() => null)
        : null;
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
  searchParams: Promise<{ before?: string; tab?: string; cursor?: string }>;
}) {
  const { handle } = await params;
  const { before, tab: requestedTab, cursor } = await searchParams;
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
  const [relationship, timeline, reasons, highlights] = await Promise.all([
    isSelf || anonymous
      ? Promise.resolve(null)
      : api<RelationshipResponse>(`/api/v1/graph/relationship/${userId}`).catch(() => null),
    // The Communities and Reels tabs are not post lists; ProfileCommunities / ProfileReels read them below.
    tab === 'communities' || tab === 'reels'
      ? Promise.resolve(null)
      : loadTab(tab, userId, { before, cursor, anonymous }),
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

  /*
   * Both ids come off the profile itself now, and this page used to fetch two more lists to get them.
   *
   * The reason it had to is worth keeping, because it explains the shape of the fix. `relationshipLabel`
   * declared a `REQUESTED` value that the server never returned — there was no branch for a pending
   * request — so a profile the viewer had already friend-requested reported `NONE`, rendered "Add friend",
   * and the press failed as a duplicate. A fixed label alone would still not have been enough: cancelling
   * needs the request's own id and accepting an incoming one needs that row's id, and neither was on
   * `ProfileView`. So the server fix was both halves at once, and this page dropped from three calls to one.
   *
   * It also removed a real ceiling. The workaround read one page of each list (`limit=100`), so somebody
   * holding more than a hundred simultaneous pending requests could have this one fall off the end and see
   * "Add friend" again. A field on the profile has no such horizon.
   */
  const outgoingRequestId = profile.outgoingFriendRequestId ?? undefined;
  const incomingRequestId = profile.incomingFriendRequestId ?? undefined;

  /*
   * The author timeline returns a bare array with no `nextCursor`, unlike the feed. So "there may be
   * more" is inferred from a full page, and the cursor is the oldest item's timestamp.
   *
   * This is weaker than the feed's explicit cursor and the difference is worth stating: because the
   * privacy gate drops individual posts during hydration, a *short* page does not prove the end of the
   * timeline. Inferring from `length === PAGE_SIZE` can therefore stop one page early. It cannot
   * produce a duplicate or a wrong post, which is the failure mode that would matter.
   */
  const posts = timeline?.items ?? [];
  const olderHref =
    tab === 'posts'
      ? posts.length === PAGE_SIZE && posts[posts.length - 1]
        ? `/u/${handle}?before=${encodeURIComponent(posts[posts.length - 1]?.createdAt ?? '')}`
        : undefined
      : timeline?.nextCursor
        ? `/u/${handle}?tab=${tab}&cursor=${encodeURIComponent(timeline.nextCursor)}`
        : undefined;
  const paged = tab === 'posts' ? Boolean(before) : Boolean(cursor);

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
              <Link href="/settings/profile" className="nx-btn-secondary">
                {t('profile.publicPage.edit')}
              </Link>
            ) : (
              <ProfileActions
                targetId={userId}
                handle={handle}
                displayName={displayName}
                relationshipLabel={profile.relationshipLabel ?? 'NONE'}
                following={relationship?.following ?? false}
                friends={relationship?.friends ?? false}
                closeFriend={relationship?.closeFriend ?? false}
                muted={relationship?.muted ?? false}
                outgoingRequestId={outgoingRequestId}
                incomingRequestId={incomingRequestId}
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
              <p className="text-base text-text">{t('profile.loadError')}</p>
              <Link
                href={tab === 'posts' ? `/u/${handle}` : `/u/${handle}?tab=${tab}`}
                className="nx-btn-secondary mt-16"
              >
                {t('common.retry')}
              </Link>
            </div>
          ) : null}

          {timeline !== null && posts.length === 0 ? (
            <div className="nx-card p-32 text-center">
              {tab === 'posts' ? (
                <>
                  <h3 className="text-lg">
                    {isSelf
                      ? t('profile.publicPage.emptySelf')
                      : t('profile.publicPage.emptyOther')}
                  </h3>
                  <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
                    {isSelf
                      ? t('profile.publicPage.emptySelfBody')
                      : // Careful wording: an empty timeline here can mean "has not posted" or "has posted
                        // nothing this viewer may see", and the page genuinely cannot tell which.
                        t('profile.publicPage.emptyOtherBody', { handle })}
                  </p>
                </>
              ) : (
                <>
                  <h3 className="text-lg">
                    {tab === 'media' ? t('profile.emptyMedia') : t('profile.emptyTagged')}
                  </h3>
                  <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
                    {/* The same care as the timeline: empty may mean "none you can see". */}
                    {tab === 'media'
                      ? t('profile.emptyMediaBody', { handle })
                      : t('profile.emptyTaggedBody', { handle })}
                  </p>
                </>
              )}
            </div>
          ) : null}

          {posts.length > 0 ? (
            <>
              <ul className="space-y-16">
                {posts.map((post) => (
                  <li key={post.id}>
                    <PostCard post={post} interactive={!anonymous} />
                  </li>
                ))}
              </ul>

              {olderHref ? (
                <div className="flex justify-center py-24">
                  <Link href={olderHref} className="nx-btn-secondary">
                    {t('common.showOlder')}
                  </Link>
                </div>
              ) : (
                <p className="py-24 text-center text-sm text-text-muted">
                  {paged ? t('common.endOfList') : null}
                </p>
              )}
            </>
          ) : null}
        </section>
      )}
    </div>
  );
}
