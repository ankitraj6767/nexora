import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import { hydratePeople } from '@/lib/people';
import { getViewer } from '@/lib/viewer';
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
 * All three endpoints carry user ids, because `socialgraph` returns ids rather than depending on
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

type IncomingPage =
  | { kind: 'ready'; items: FriendRequestView[]; nextCursor: string | null }
  | { kind: 'invalid' | 'unavailable' };
const requestUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const opaque = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '';
function incomingHref(cursor?: string) {
  return cursor === undefined
    ? '/requests'
    : `/requests?incomingCursor=${encodeURIComponent(cursor)}`;
}
// Compare the native PostgreSQL microsecond tuple without rounding it to JS milliseconds.
function instantKey(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(value);
  if (!match) return null;
  const second = match[1],
    fraction = match[2] ?? '';
  if (!second || (fraction.length > 6 && /[1-9]/.test(fraction.slice(6)))) return null;
  const date = new Date(`${second}Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== second) return null;
  return `${second}.${fraction.padEnd(6, '0').slice(0, 6)}`;
}
function exactIncoming(
  value: unknown,
  current?: string,
  owner?: string,
): value is {
  items: FriendRequestView[];
  nextCursor: string | null;
  totalCount: null;
  empty: boolean;
} {
  if (!value || typeof value !== 'object') return false;
  const page = value as {
    items?: FriendRequestView[];
    nextCursor?: unknown;
    totalCount?: unknown;
    empty?: unknown;
  };
  if (
    !Array.isArray(page.items) ||
    page.items.length > LIMIT ||
    page.empty !== (page.items.length === 0) ||
    page.totalCount !== null ||
    !(page.nextCursor === null || (opaque(page.nextCursor) && page.nextCursor !== current))
  )
    return false;
  const ids = new Set<string>(),
    users = new Set<string>();
  let previous: { when: string; id: string } | null = null;
  for (const row of page.items) {
    const when = instantKey(row?.createdAt);
    if (
      typeof row?.requestId !== 'string' ||
      !requestUuid.test(row.requestId) ||
      typeof row.userId !== 'string' ||
      !requestUuid.test(row.userId) ||
      row.userId === owner ||
      ids.has(row.requestId) ||
      users.has(row.userId) ||
      !when ||
      (previous !== null &&
        (when > previous.when || (when === previous.when && row.requestId >= previous.id))) ||
      (row.message != null && (typeof row.message !== 'string' || row.message.length > 300))
    )
      return false;
    ids.add(row.requestId);
    users.add(row.userId);
    previous = { when, id: row.requestId };
  }
  return true;
}
async function loadIncoming(
  raw: string | string[] | undefined,
  owner?: string,
): Promise<IncomingPage> {
  if (raw !== undefined && !opaque(raw)) return { kind: 'invalid' };
  try {
    const query = new URLSearchParams({ limit: String(LIMIT) });
    if (raw !== undefined) query.set('cursor', raw);
    const result = await api<unknown>(`/api/v1/graph/friend-requests/incoming/page?${query}`, {
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
    });
    return exactIncoming(result, raw, owner)
      ? { kind: 'ready', items: result.items, nextCursor: result.nextCursor }
      : { kind: 'unavailable' };
  } catch (error) {
    return error instanceof ApiError && error.status === 400 && error.code === 'INVALID_CURSOR'
      ? { kind: 'invalid' }
      : { kind: 'unavailable' };
  }
}

export default async function RequestsPage({
  searchParams,
}: {
  searchParams: Promise<{ incomingCursor?: string | string[] }>;
}) {
  const t = await getT();
  const raw = (await searchParams).incomingCursor;
  const cursor = opaque(raw) ? raw : undefined;
  // Reuse the layout's request-cached exact actor; an unavailable identity is not inferred.
  const viewer = await getViewer().catch(() => null);
  const owner =
    viewer?.kind === 'signed-in' &&
    typeof viewer.me.userId === 'string' &&
    requestUuid.test(viewer.me.userId)
      ? viewer.me.userId
      : undefined;
  /*
   * All three lists in parallel, each allowed to fail alone.
   *
   * The follow-request list is the one most likely to be empty: it only ever has rows when the viewer
   * has follow approval switched on, which most accounts will not.
   */
  const [incomingPage, outgoing, followRequests] = await Promise.all([
    loadIncoming(raw, owner),
    requestList(api<FriendRequestView[]>(`/api/v1/graph/friend-requests/outgoing?limit=${LIMIT}`)),
    requestList(api<PendingFollowView[]>(`/api/v1/graph/follow-requests?limit=${LIMIT}`)),
  ]);

  const incoming = incomingPage.kind === 'ready' ? incomingPage.items : null;
  const next = incomingPage.kind === 'ready' ? incomingPage.nextCursor : null;
  const retryHref = incomingHref(incomingPage.kind === 'invalid' ? undefined : cursor);

  // One hydration call for every id on the page rather than one per list, so a viewer who has both a
  // friend request and a follow request from the same person costs one lookup instead of two.
  const people = await hydratePeople([
    ...(incoming ?? []).map((request) => request.userId),
    ...(outgoing ?? []).map((request) => request.userId),
    ...(followRequests ?? []).map((request) => request.userId),
  ]);

  const nothingAtAll =
    raw === undefined &&
    incoming?.length === 0 &&
    next === null &&
    outgoing?.length === 0 &&
    followRequests?.length === 0;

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

      {incomingPage.kind !== 'ready' || (incoming?.length ?? 0) > 0 || raw !== undefined || next ? (
        <section aria-labelledby="incoming-friends" className="space-y-8">
          <h2 id="incoming-friends" className="text-base font-semibold">
            {t('requests.friendRequests')}
          </h2>
          {incomingPage.kind === 'ready' ? (
            <>
              {incomingPage.items.length > 0 ? (
                <ul className="nx-card divide-y divide-border">
                  {incomingPage.items.map((request) => {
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
              ) : (
                <p className="nx-card p-16 text-sm text-text-muted">
                  {t('requests.incomingPageEmpty')}
                </p>
              )}
              {cursor || next ? (
                <nav
                  aria-label={t('requests.friendRequests')}
                  className="flex flex-wrap justify-center gap-8"
                >
                  {cursor ? (
                    <Link href={incomingHref()} prefetch={false} className="nx-btn-secondary">
                      {t('requests.incomingFirstPage')}
                    </Link>
                  ) : null}
                  {next ? (
                    <Link href={incomingHref(next)} prefetch={false} className="nx-btn-secondary">
                      {t('common.showOlder')}
                    </Link>
                  ) : null}
                </nav>
              ) : null}
            </>
          ) : (
            <div role="alert" className="nx-card space-y-8 p-16 text-sm text-danger">
              <p>
                {t(
                  incomingPage.kind === 'invalid'
                    ? 'requests.incomingCursorInvalid'
                    : 'requests.partial',
                )}
              </p>
              <a href={retryHref} className="nx-btn-secondary">
                {t(incomingPage.kind === 'invalid' ? 'requests.incomingFirstPage' : 'common.retry')}
              </a>
            </div>
          )}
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

      {outgoing === null || followRequests === null ? (
        <p role="alert" className="nx-card p-16 text-sm text-danger">
          {t('requests.partial')}{' '}
          <a href={retryHref} className="underline">
            {t('common.retry')}
          </a>
          .
        </p>
      ) : null}
    </div>
  );
}
