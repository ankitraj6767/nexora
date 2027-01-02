import Link from 'next/link';
import { notFound } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { getViewer } from '@/lib/viewer';
import type { ProfileView } from '@/lib/types';
import { getT } from '@/i18n/server';
import type { Translator } from '@/i18n/translate';
import { fetchGraphPage, type GraphListKind, type GraphPage } from './graph-list';
import { GraphListRows } from './GraphListRows';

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
 *
 * <h2>Paging</h2>
 * The first page renders here; later pages are appended by `GraphListRows` through a Server Action, on the
 * `before`/`beforeId` keyset cursor the three routes accept. See `graph-list.ts` for when a next page is
 * offered.
 */

const LISTS = (
  t: Translator,
): Record<
  GraphListKind,
  {
    heading: string;
    /** Shown when the list is genuinely empty. */
    empty: (handle: string, isSelf: boolean) => string;
    /** Shown when the owner's settings withhold the list. */
    withheld: (handle: string) => string;
    sinceLabel: string;
  }
> => ({
  followers: {
    heading: t('graphList.followers'),
    empty: (handle, isSelf) =>
      isSelf ? t('graphList.followersEmptySelf') : t('graphList.followersEmpty', { handle }),
    withheld: (handle) => t('graphList.followersWithheld', { handle }),
    sinceLabel: t('graphList.sinceFollowers'),
  },
  following: {
    heading: t('graphList.following'),
    empty: (handle, isSelf) =>
      isSelf ? t('graphList.followingEmptySelf') : t('graphList.followingEmpty', { handle }),
    withheld: (handle) => t('graphList.followingWithheld', { handle }),
    sinceLabel: t('graphList.sinceFollowing'),
  },
  friends: {
    heading: t('graphList.friends'),
    empty: (handle, isSelf) =>
      isSelf ? t('graphList.friendsEmptySelf') : t('graphList.friendsEmpty', { handle }),
    withheld: (handle) => t('graphList.friendsWithheld', { handle }),
    sinceLabel: t('graphList.sinceFriends'),
  },
});

export async function GraphListPage({ handle, list }: { handle: string; list: GraphListKind }) {
  const t = await getT();
  const copy = LISTS(t)[list];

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
   *   page !== null            the first page, possibly empty
   *   withheld === true        the owner's settings refused it (403)
   *   error !== null           something else went wrong, and a retry is worth offering
   */
  let page: GraphPage | null = null;
  let withheld = false;
  let error: string | null = null;

  try {
    page = await fetchGraphPage(list, userId, null);
  } catch (caught) {
    if (caught instanceof ApiError && caught.status === 403) {
      // The three list-private codes exist so this branch can say something specific and calm rather
      // than "Forbidden".
      withheld = true;
    } else if (caught instanceof ApiError && caught.status === 404) {
      notFound();
    } else {
      error = caught instanceof ApiError ? caught.message : t('graphList.loadError');
    }
  }

  // The layout already resolves this request's viewer; getViewer is request-cached.
  const viewer = page?.rows.length ? await getViewer().catch(() => null) : null;
  const viewerId = viewer?.kind === 'signed-in' ? viewer.me.userId : undefined;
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
          <h2 className="text-lg">{t('graphList.privateTitle')}</h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            {copy.withheld(handle)}
          </p>
          <p className="mx-auto mt-8 max-w-prose text-xs text-text-subtle">
            {t('graphList.privateNote')}
          </p>
        </div>
      ) : null}

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{error}</p>
          <Link href={`/u/${handle}/${list}`} className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : null}

      {page !== null && page.rows.length === 0 ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">{t('graphList.emptyTitle')}</h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            {copy.empty(handle, isSelf)}
          </p>
        </div>
      ) : null}

      {page !== null && page.rows.length > 0 ? (
        <GraphListRows
          // Keyed by list and account so a client navigation between two lists starts from the new
          // first page rather than carrying the previous list's appended rows.
          key={`${viewerId ?? 'unknown'}:${list}:${userId}`}
          list={list}
          userId={userId}
          viewerId={viewerId}
          reviewHref={`/u/${encodeURIComponent(handle)}/${list}`}
          initialRows={page.rows}
          initialNext={page.next}
          initialProbeUnavailable={page.probeUnavailable === true}
          sinceLabel={copy.sinceLabel}
        />
      ) : null}
    </div>
  );
}
