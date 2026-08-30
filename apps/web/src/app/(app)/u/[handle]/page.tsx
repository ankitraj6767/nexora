import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { FriendRequestView, PostView, ProfileView, RelationshipResponse } from '@/lib/types';
import { absoluteTime, compactCount, relativeTime } from '@/lib/format';
import { Avatar } from '../../Avatar';
import { PostCard } from '../../PostCard';
import { ProfileActions } from './ProfileActions';
import { reportReasons } from '../../report-actions';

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

export async function generateMetadata({
  params,
}: {
  params: Promise<{ handle: string }>;
}): Promise<Metadata> {
  const { handle } = await params;

  // Read through the same gated endpoint the page uses. A metadata path that bypassed the privacy
  // check would leak a withheld display name into a <title>, which is exactly the SEO leak brief §83
  // rules out — and titles are the part that ends up in a link preview.
  try {
    const profile = await api<ProfileView>(`/api/v1/users/${encodeURIComponent(handle)}`);
    return {
      title: profile.displayName ? `${profile.displayName} (@${handle})` : `@${handle}`,
      // The bio is only present here when the viewer was permitted to see it, so it is safe to use.
      ...(profile.bio ? { description: profile.bio } : {}),
    };
  } catch {
    // An unavailable profile gets a neutral title rather than one built from the requested handle,
    // which would confirm the handle to a crawler.
    return { title: 'Profile' };
  }
}

export default async function ProfilePage({
  params,
  searchParams,
}: {
  params: Promise<{ handle: string }>;
  searchParams: Promise<{ before?: string }>;
}) {
  const { handle } = await params;
  const { before } = await searchParams;

  let profile: ProfileView;
  try {
    profile = await api<ProfileView>(`/api/v1/users/${encodeURIComponent(handle)}`);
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
  const [relationship, outgoing, incoming, timeline, reasons] = await Promise.all([
    isSelf
      ? Promise.resolve(null)
      : api<RelationshipResponse>(`/api/v1/graph/relationship/${userId}`).catch(() => null),
    /*
     * Why the friend-request lists are read here at all.
     *
     * `ProfileView.relationshipLabel` declares a `REQUESTED` value that `ProfileService.label()` never
     * returns — there is no branch for a pending request — so a profile the viewer has already
     * friend-requested reports `NONE` and would render "Add friend", which then fails as a duplicate.
     *
     * More importantly, even a fixed label would not be enough: cancelling a request needs its
     * `requestId`, and accepting an incoming one needs that row's id too. Neither is on `ProfileView`.
     * So these lists are the only way to render the friend button correctly, and they double as the
     * fix for the missing label. The backend gap is tracked in TODO.md.
     *
     * One page of each, which is the honest limitation: somebody holding more than 100 simultaneous
     * pending requests could have this one fall off the end and see "Add friend" again. The request
     * would then be refused with a clear duplicate error rather than silently doing something wrong.
     */
    isSelf
      ? Promise.resolve([])
      : api<FriendRequestView[]>('/api/v1/graph/friend-requests/outgoing?limit=100').catch(
          () => [],
        ),
    isSelf
      ? Promise.resolve([])
      : api<FriendRequestView[]>('/api/v1/graph/friend-requests/incoming?limit=100').catch(
          () => [],
        ),
    api<PostView[]>(
      `/api/v1/posts/by/${userId}?limit=${PAGE_SIZE}${
        before ? `&before=${encodeURIComponent(before)}` : ''
      }`,
    ).catch(() => null),
    isSelf ? Promise.resolve([]) : reportReasons(),
  ]);

  const outgoingRequestId = outgoing.find((request) => request.userId === userId)?.requestId;
  const incomingRequestId = incoming.find((request) => request.userId === userId)?.requestId;

  /*
   * The author timeline returns a bare array with no `nextCursor`, unlike the feed. So "there may be
   * more" is inferred from a full page, and the cursor is the oldest item's timestamp.
   *
   * This is weaker than the feed's explicit cursor and the difference is worth stating: because the
   * privacy gate drops individual posts during hydration, a *short* page does not prove the end of the
   * timeline. Inferring from `length === PAGE_SIZE` can therefore stop one page early. It cannot
   * produce a duplicate or a wrong post, which is the failure mode that would matter.
   */
  const posts = timeline ?? [];
  const olderCursor = posts.length === PAGE_SIZE ? posts[posts.length - 1]?.createdAt : undefined;

  const detailRows = [
    profile.pronouns ? { label: 'Pronouns', value: profile.pronouns } : null,
    profile.locationText ? { label: 'Location', value: profile.locationText } : null,
    profile.workplace ? { label: 'Work', value: profile.workplace } : null,
    profile.education ? { label: 'Education', value: profile.education } : null,
  ].filter((row): row is { label: string; value: string } => row !== null);

  return (
    <div className="space-y-16">
      <header className="nx-card overflow-hidden">
        {/*
          A flat tinted band, not an <img>. `coverMediaId` exists on the response and nothing can
          upload one — there is no avatar or cover field on the profile PATCH — so an image element
          would be a broken graphic on every profile. A tone from the palette is honest decoration.
        */}
        <div aria-hidden="true" className="h-64 bg-accent-subtle sm:h-96" />

        <div className="p-16 sm:p-24">
          <div className="-mt-40 flex flex-wrap items-end justify-between gap-16 sm:-mt-48">
            <Avatar displayName={displayName} size="xl" className="ring-4 ring-surface" />

            {isSelf ? (
              <Link href="/settings/profile" className="nx-btn-secondary">
                Edit profile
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
                  title="Verified account"
                  className="rounded-full bg-accent px-8 py-2 text-2xs font-semibold text-text-on-accent"
                >
                  <span aria-hidden="true">✓</span>
                  <span className="sr-only">Verified account</span>
                </span>
              ) : null}
            </h1>
            <p className="text-sm text-text-muted">@{handle}</p>
          </div>

          {profile.bio ? (
            <p className="mt-12 whitespace-pre-wrap text-base text-text">{profile.bio}</p>
          ) : null}

          {profile.websiteUrl ? (
            <p className="mt-12 text-sm">
              <a
                href={profile.websiteUrl}
                // ugc + nofollow: a user-supplied link must not pass ranking signal, and noreferrer
                // keeps the profile URL out of the destination's referer log.
                rel="noopener noreferrer nofollow ugc"
                target="_blank"
                className="nx-focusable rounded-sm text-accent-text underline decoration-border-strong underline-offset-2 hover:decoration-accent"
              >
                {/* Scheme stripped for display only. The href keeps it, so the link still works. */}
                {profile.websiteUrl.replace(/^https?:\/\//, '')}
              </a>
            </p>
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
                  href={`/u/${handle}/followers`}
                  className="nx-focusable rounded-sm hover:underline"
                >
                  <span className="font-semibold text-text">
                    {compactCount(profile.followerCount)}
                  </span>{' '}
                  <span className="text-text-muted">
                    {profile.followerCount === 1 ? 'follower' : 'followers'}
                  </span>
                </Link>
              </li>
            ) : null}

            {profile.followingCount !== undefined && profile.followingCount !== null ? (
              <li>
                <Link
                  href={`/u/${handle}/following`}
                  className="nx-focusable rounded-sm hover:underline"
                >
                  <span className="font-semibold text-text">
                    {compactCount(profile.followingCount)}
                  </span>{' '}
                  <span className="text-text-muted">following</span>
                </Link>
              </li>
            ) : null}

            {profile.friendCount !== undefined && profile.friendCount !== null ? (
              <li>
                <Link
                  href={`/u/${handle}/friends`}
                  className="nx-focusable rounded-sm hover:underline"
                >
                  <span className="font-semibold text-text">
                    {compactCount(profile.friendCount)}
                  </span>{' '}
                  <span className="text-text-muted">
                    {profile.friendCount === 1 ? 'friend' : 'friends'}
                  </span>
                </Link>
              </li>
            ) : null}

            {profile.joinedAt ? (
              <li className="text-text-muted">
                Joined{' '}
                <time dateTime={profile.joinedAt} title={absoluteTime(profile.joinedAt)}>
                  {relativeTime(profile.joinedAt)}
                </time>
              </li>
            ) : null}
          </ul>
        </div>
      </header>

      <section aria-labelledby="profile-posts">
        <h2 id="profile-posts" className="sr-only">
          Posts
        </h2>

        {timeline === null ? (
          <div role="alert" className="nx-card p-24 text-center">
            <p className="text-base text-text">We could not load these posts.</p>
            <Link href={`/u/${handle}`} className="nx-btn-secondary mt-16">
              Try again
            </Link>
          </div>
        ) : null}

        {timeline !== null && posts.length === 0 ? (
          <div className="nx-card p-32 text-center">
            <h3 className="text-lg">{isSelf ? 'You have not posted yet' : 'Nothing to show'}</h3>
            <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
              {isSelf
                ? 'Anything you post will appear here, including posts only you can see.'
                : // Careful wording: an empty timeline here can mean "has not posted" or "has posted
                  // nothing this viewer may see", and the page genuinely cannot tell which.
                  `There are no posts from @${handle} that you can see.`}
            </p>
          </div>
        ) : null}

        {posts.length > 0 ? (
          <>
            <ul className="space-y-16">
              {posts.map((post) => (
                <li key={post.id}>
                  <PostCard post={post} />
                </li>
              ))}
            </ul>

            {olderCursor ? (
              <div className="flex justify-center py-24">
                <Link
                  href={`/u/${handle}?before=${encodeURIComponent(olderCursor)}`}
                  className="nx-btn-secondary"
                >
                  Show older posts
                </Link>
              </div>
            ) : (
              <p className="py-24 text-center text-sm text-text-muted">
                {before ? 'That is the end.' : null}
              </p>
            )}
          </>
        ) : null}
      </section>
    </div>
  );
}
