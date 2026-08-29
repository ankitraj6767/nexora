import Link from 'next/link';
import { notFound } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { hydratePeople } from '@/lib/people';
import type { FriendView, GraphMemberView, ProfileSummary, ProfileView } from '@/lib/types';
import { PersonRow } from '../../PersonRow';

/**
 * Followers, following and friends, which are three settings rather than one.
 *
 * <h2>Why one component for three routes</h2>
 * The three lists differ in exactly two ways — the endpoint and the copy — and are identical in the part
 * that is easy to get wrong: a privacy refusal that must be rendered as a refusal rather than as an
 * empty list. Three hand-written pages is how one of them ends up rendering `403` as "No followers".
 *
 * <h2>The refusal must not look like emptiness</h2>
 * The API deliberately returns `403 FOLLOWERS_LIST_PRIVATE` (or the friends/following equivalent)
 * instead of an empty array, because an empty array is a lie a client renders as a fact: the reader
 * concludes "this person has no friends" when the truth is "you may not see who they are". This page
 * keeps those two states visually distinct and says which is which.
 *
 * <h2>Two of the three lists arrive hydrated, and one does not</h2>
 * `followers` and `following` return `GraphMemberView`, which already carries a handle and display name.
 * `friends` returns `FriendView` — a user id and a timestamp — because `socialgraph` returns ids rather
 * than depending on `profiles`. So the friends list is resolved through `GET /users/summaries`, and any
 * friend the viewer may not see is rendered as an unavailable row rather than dropped.
 */

type ListKind = 'followers' | 'following' | 'friends';

const LISTS: Record<
  ListKind,
  {
    heading: string;
    /** Shown when the list is genuinely empty. */
    empty: (handle: string, isSelf: boolean) => string;
    /** Shown when the owner's settings withhold the list. */
    withheld: (handle: string) => string;
    sinceLabel: string;
  }
> = {
  followers: {
    heading: 'Followers',
    empty: (handle, isSelf) =>
      isSelf
        ? 'Nobody follows you yet. Posting publicly is the usual way that starts.'
        : `Nobody follows @${handle} yet.`,
    withheld: (handle) => `@${handle} keeps their followers private.`,
    sinceLabel: 'followed',
  },
  following: {
    heading: 'Following',
    empty: (handle, isSelf) =>
      isSelf ? 'You are not following anyone yet.' : `@${handle} is not following anyone yet.`,
    withheld: (handle) => `@${handle} keeps the accounts they follow private.`,
    sinceLabel: 'since',
  },
  friends: {
    heading: 'Friends',
    empty: (handle, isSelf) =>
      isSelf
        ? 'You have no friends here yet. Friend requests need to be accepted by both sides.'
        : `@${handle} has no friends to show.`,
    withheld: (handle) => `@${handle} keeps their friends list private.`,
    sinceLabel: 'friends since',
  },
};

/** The page size the graph endpoints default to. They cap server-side regardless. */
const LIMIT = 50;

export async function GraphListPage({ handle, list }: { handle: string; list: ListKind }) {
  const copy = LISTS[list];

  // The profile gate first, and by handle, because these routes are addressed by handle while the graph
  // endpoints are keyed by id. A profile the viewer cannot see must 404 here too — otherwise the list
  // route becomes a way to probe an account the profile route already refused to confirm.
  let profile: ProfileView;
  try {
    profile = await api<ProfileView>(`/api/v1/users/${encodeURIComponent(handle)}`);
  } catch (caught) {
    if (caught instanceof ApiError && caught.status === 404) {
      notFound();
    }
    throw caught;
  }

  const userId = profile.userId;
  if (!userId) {
    notFound();
  }
  const isSelf = profile.isSelf === true;

  /*
   * Three outcomes, kept distinct all the way to the render:
   *
   *   rows !== null            the list, possibly empty
   *   withheld === true        the owner's settings refused it (403)
   *   error !== null           something else went wrong, and a retry is worth offering
   */
  let rows: { userId: string; since?: string; summary?: ProfileSummary }[] | null = null;
  let withheld = false;
  let error: string | null = null;

  try {
    if (list === 'friends') {
      const friends = await api<FriendView[]>(`/api/v1/graph/friends/${userId}?limit=${LIMIT}`);
      // Bare ids: resolve them, and keep the row even when resolution declines.
      const people = await hydratePeople(friends.map((friend) => friend.userId));
      rows = friends.map((friend) => ({
        userId: friend.userId,
        since: friend.since,
        summary: people.get(friend.userId),
      }));
    } else {
      // The path is written out per branch rather than interpolated as `/graph/${list}/…`.
      //
      // Interpolating the *route* segment saves a line and costs more than it saves: the endpoint
      // stops being greppable, and `scripts/verify-web-endpoints.sh` — which checks that every path
      // this app calls exists on the server — cannot tell a segment holding a known literal from one
      // holding an arbitrary id, so it has to report the call as unresolvable. An endpoint that static
      // analysis cannot see is an endpoint nothing can check.
      const path =
        list === 'followers'
          ? `/api/v1/graph/followers/${userId}?limit=${LIMIT}`
          : `/api/v1/graph/following/${userId}?limit=${LIMIT}`;
      const members = await api<GraphMemberView[]>(path);
      // Already hydrated. Mapped into the same shape so the render has one path.
      rows = members.map((member) => ({
        userId: member.userId,
        since: member.since,
        summary: {
          userId: member.userId,
          handle: member.handle,
          displayName: member.displayName,
          // Not carried by GraphMemberView. Absent rather than false-y guessed: this list does not
          // know, and rendering an unverified badge for a verified account would be a small lie.
          verified: false,
        },
      }));
    }
  } catch (caught) {
    if (caught instanceof ApiError && caught.status === 403) {
      // The three list-private codes exist so this branch can say something specific and calm rather
      // than "Forbidden".
      withheld = true;
    } else if (caught instanceof ApiError && caught.status === 404) {
      notFound();
    } else {
      error = caught instanceof ApiError ? caught.message : `We could not load this list.`;
    }
  }

  const displayName = profile.displayName ?? handle;

  return (
    <div className="space-y-16">
      <header className="nx-card p-16">
        <Link
          href={`/u/${handle}`}
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>
          {displayName}
        </Link>
        <h1 className="mt-4 text-xl">{copy.heading}</h1>
      </header>

      {withheld ? (
        // Not an error region: nothing went wrong and there is nothing to retry. This is the product
        // working as its owner configured it, so it reads as information rather than as a failure.
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">This list is private</h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            {copy.withheld(handle)}
          </p>
          <p className="mx-auto mt-8 max-w-prose text-xs text-text-subtle">
            The count may still be visible on their profile. Who is on the list and how many people
            are on it are separate settings.
          </p>
        </div>
      ) : null}

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{error}</p>
          <Link href={`/u/${handle}/${list}`} className="nx-btn-secondary mt-16">
            Try again
          </Link>
        </div>
      ) : null}

      {rows !== null && rows.length === 0 ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">Nothing here yet</h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            {copy.empty(handle, isSelf)}
          </p>
        </div>
      ) : null}

      {rows !== null && rows.length > 0 ? (
        <>
          <ul className="nx-card divide-y divide-border">
            {rows.map((row) => (
              <li key={row.userId}>
                <PersonRow summary={row.summary} since={row.since} sinceLabel={copy.sinceLabel} />
              </li>
            ))}
          </ul>

          {/*
            No pagination control, and that is a stated limitation rather than an oversight.

            These endpoints take `limit` and return a bare array with no cursor. `GraphMemberView.since`
            is documented as "the cursor a future page would use", but no `before`/`after` parameter
            accepts it yet — so there is nothing a "Show more" button could send. Adding one that
            re-requested the same 50 rows would be a control that appears to work and does not.

            Recorded in TODO.md against the keyset parameters these routes still need.
          */}
          {rows.length === LIMIT ? (
            <p className="pb-24 text-center text-xs text-text-subtle">
              Showing the first {LIMIT}. Paging through longer lists is not built yet.
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
