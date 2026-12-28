import Link from 'next/link';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import { hydratePeople } from '@/lib/people';
import type { FriendRequestView, PendingFollowView } from '@/lib/types';
import { getT } from '@/i18n/server';
import { PersonRow } from '../PersonRow';
import { RequestActions } from './RequestActions';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('requests.title') };
}

/**
 * Friend requests and follow requests.
 *
 * <h2>Three lists, because they are three different decisions</h2>
 * An incoming friend request asks for mutual access. An incoming follow request asks for one-way access
 * and only exists when the viewer has follow approval switched on. An outgoing friend request is not a
 * decision at all — it is something the viewer can withdraw. Merging them into one "Requests" list would
 * mean one set of buttons standing for three different consequences.
 *
 * <h2>Every row needs hydrating</h2>
 * All three endpoints return bare user ids, because `socialgraph` returns ids rather than depending on
 * `profiles`. So each list is resolved through `GET /users/summaries`, and an unavailable profile has no
 * name or profile link. The pending record is still the authenticated caller's own request; its controls
 * stay reachable by that record's opaque id. The backend re-checks reachability on accept/approve, and
 * allows a private-profile requester who chose to seek this relationship.
 *
 * <h2>The outgoing list can never show a decline</h2>
 * `/outgoing` returns only `PENDING` rows, so a request that was declined simply leaves the list rather
 * than changing state. That is deliberate on the server's part — watching a request turn into `DECLINED`
 * would make declining observable — and it means this page must not imply that a vanished row was
 * refused. It says nothing about why.
 */

const LIMIT = 50;

/** A failed or non-array response is unavailable, not an empty request list. */
async function requestList<T>(result: Promise<T[]>): Promise<T[] | null> {
  try {
    const rows = await result;
    return Array.isArray(rows) ? rows : null;
  } catch {
    return null;
  }
}

export default async function RequestsPage() {
  const t = await getT();
  /*
   * All three lists in parallel, each allowed to fail alone.
   *
   * The follow-request list is the one most likely to be empty: it only ever has rows when the viewer
   * has follow approval switched on, which most accounts will not.
   */
  const [incoming, outgoing, followRequests] = await Promise.all([
    requestList(api<FriendRequestView[]>(`/api/v1/graph/friend-requests/incoming?limit=${LIMIT}`)),
    requestList(api<FriendRequestView[]>(`/api/v1/graph/friend-requests/outgoing?limit=${LIMIT}`)),
    requestList(api<PendingFollowView[]>(`/api/v1/graph/follow-requests?limit=${LIMIT}`)),
  ]);

  // One hydration call for every id on the page rather than one per list, so a viewer who has both a
  // friend request and a follow request from the same person costs one lookup instead of two.
  const people = await hydratePeople([
    ...(incoming ?? []).map((request) => request.userId),
    ...(outgoing ?? []).map((request) => request.userId),
    ...(followRequests ?? []).map((request) => request.userId),
  ]);

  const nothingAtAll =
    incoming?.length === 0 && outgoing?.length === 0 && followRequests?.length === 0;

  return (
    <div className="space-y-24">
      <h1 className="text-xl">{t('requests.title')}</h1>

      {nothingAtAll ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">{t('requests.emptyTitle')}</h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            {t('requests.emptyBody')}
          </p>
          <Link href="/search" className="nx-btn-secondary mt-16">
            {t('requests.findPeople')}
          </Link>
        </div>
      ) : null}

      {incoming && incoming.length > 0 ? (
        <section aria-labelledby="incoming-friends" className="space-y-8">
          <h2 id="incoming-friends" className="text-base font-semibold">
            {t('requests.friendRequests')}
          </h2>
          <ul className="nx-card divide-y divide-border">
            {incoming.map((request) => {
              const summary = people.get(request.userId);
              const action = (
                <RequestActions
                  kind="friend-incoming"
                  id={request.requestId}
                  handle={summary?.handle}
                />
              );
              return (
                <li key={request.requestId}>
                  <PersonRow
                    summary={summary}
                    since={request.createdAt}
                    sinceLabel={t('requests.asked')}
                    action={action}
                    unavailableAction={action}
                  />
                  {request.message ? (
                    <p className="px-12 pb-12 ps-64 text-sm text-text-muted">
                      {/* The requester's own words, at most 300 characters server-side. */}
                      {request.message}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {followRequests && followRequests.length > 0 ? (
        <section aria-labelledby="incoming-follows" className="space-y-8">
          <h2 id="incoming-follows" className="text-base font-semibold">
            {t('requests.followRequests')}
          </h2>
          <p className="text-xs text-text-muted">{t('requests.followRequestsNote')}</p>
          <ul className="nx-card divide-y divide-border">
            {followRequests.map((request) => {
              const action = <RequestActions kind="follow-incoming" id={request.followId} />;
              return (
                <li key={request.followId}>
                  <PersonRow
                    summary={people.get(request.userId)}
                    since={request.requestedAt}
                    sinceLabel={t('requests.asked')}
                    action={action}
                    unavailableAction={action}
                  />
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {outgoing && outgoing.length > 0 ? (
        <section aria-labelledby="outgoing-friends" className="space-y-8">
          <h2 id="outgoing-friends" className="text-base font-semibold">
            {t('requests.sent')}
          </h2>
          <p className="text-xs text-text-muted">
            {/*
              Careful wording. A request that was declined has already left this list, and the product
              deliberately never reports a decline — so "waiting" is the only thing that can honestly be
              said about every row here.
            */}
            {t('requests.sentNote')}
          </p>
          <ul className="nx-card divide-y divide-border">
            {outgoing.map((request) => {
              const summary = people.get(request.userId);
              const action = (
                <RequestActions
                  kind="friend-outgoing"
                  id={request.requestId}
                  handle={summary?.handle}
                />
              );
              return (
                <li key={request.requestId}>
                  <PersonRow
                    summary={summary}
                    since={request.createdAt}
                    sinceLabel={t('requests.sentSince')}
                    action={action}
                    unavailableAction={action}
                  />
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {incoming === null || outgoing === null || followRequests === null ? (
        <p role="alert" className="nx-card p-16 text-sm text-danger">
          {t('requests.partial')}{' '}
          <a href="/requests" className="underline">
            {t('common.retry')}
          </a>
          .
        </p>
      ) : null}
    </div>
  );
}
