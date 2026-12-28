import { api, ApiError } from '@/lib/api';
import { hydratePeople } from '@/lib/people';
import type { FriendView, GraphMemberView, ProfileSummary } from '@/lib/types';

/**
 * One page of a followers, following or friends list, shared by the first render and "Load more".
 *
 * <h2>The cursor</h2>
 * Keyset, newest edge first: the last row's `since` goes back as `before` and its `userId` as `beforeId`
 * (`GraphController#followers`, `FriendRequestController#friendsOf`). `before` alone would skip an edge that
 * shares the boundary timestamp; the id closes that.
 *
 * <h2>When there is a next page</h2>
 * The server's rule is that only an *empty* page is the end. A followers page can be short while more remain,
 * because accounts that no longer resolve are dropped after the fetch — and the configured page ceiling can be
 * below what was asked for. So:
 *
 *   - a full page means there is more,
 *   - an empty page means there is not,
 *   - a short page is checked with a one-row probe past its last row.
 *
 * The probe is what keeps "Load more" honest: without it, every short list would carry a button that loads
 * nothing, and with a plain `length < limit` rule a list shortened by a dropped account would stop early.
 */

export type GraphListKind = 'followers' | 'following' | 'friends';

export interface GraphRow {
  userId: string;
  since?: string;
  /** Absent when the viewer may not see this account — rendered as an unavailable row, not dropped. */
  summary?: ProfileSummary;
}

export interface GraphCursor {
  /** ISO instant: the last row's `since`. */
  before: string;
  /** The last row's `userId`. */
  beforeId: string;
}

export interface GraphPage {
  rows: GraphRow[];
  /** Where the next page starts, or null at the end. */
  next: GraphCursor | null;
  /** The known rows loaded, but the existing one-row continuation check was unavailable. */
  probeUnavailable?: true;
}

/** The size the friends route caps at (`page-size-max`), and what the other two default to. */
export const GRAPH_PAGE_SIZE = 50;

function query(limit: number, cursor: GraphCursor | null): string {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) {
    params.set('before', cursor.before);
    params.set('beforeId', cursor.beforeId);
  }
  return params.toString();
}

/*
 * The paths are written out per list rather than interpolated as `/graph/${list}/…`, so each endpoint stays
 * greppable and `scripts/verify-web-endpoints.sh` can check it exists on the server.
 */
function fetchFriends(userId: string, limit: number, cursor: GraphCursor | null) {
  return api<FriendView[]>(`/api/v1/graph/friends/${userId}?${query(limit, cursor)}`);
}

function fetchMembers(
  list: 'followers' | 'following',
  userId: string,
  limit: number,
  cursor: GraphCursor | null,
) {
  return list === 'followers'
    ? api<GraphMemberView[]>(`/api/v1/graph/followers/${userId}?${query(limit, cursor)}`)
    : api<GraphMemberView[]>(`/api/v1/graph/following/${userId}?${query(limit, cursor)}`);
}

/**
 * Reads one page.
 *
 * @throws ApiError as the endpoint does — `403` for a withheld list, `404` for an account the viewer cannot see
 */
export async function fetchGraphPage(
  list: GraphListKind,
  userId: string,
  cursor: GraphCursor | null,
): Promise<GraphPage> {
  let raw: { userId: string; since: string }[];
  let rows: GraphRow[];
  if (list === 'friends') {
    const friends = await fetchFriends(userId, GRAPH_PAGE_SIZE, cursor);
    // Bare ids: resolve them, and keep the row even when resolution declines.
    const people = await hydratePeople(friends.map((friend) => friend.userId));
    raw = friends;
    rows = friends.map((friend) => ({
      userId: friend.userId,
      since: friend.since,
      summary: people.get(friend.userId),
    }));
  } else {
    const members = await fetchMembers(list, userId, GRAPH_PAGE_SIZE, cursor);
    raw = members;
    // Already hydrated. Mapped into the same shape so the render has one path.
    rows = members.map((member) => ({
      userId: member.userId,
      since: member.since,
      summary: {
        userId: member.userId,
        handle: member.handle,
        displayName: member.displayName,
        // Not carried by GraphMemberView. False rather than guessed: this list does not know.
        verified: false,
      },
    }));
  }

  const last = raw.at(-1);
  if (!last) {
    return { rows, next: null };
  }
  const next: GraphCursor = { before: last.since, beforeId: last.userId };
  if (raw.length >= GRAPH_PAGE_SIZE) {
    return { rows, next };
  }
  // Keep the exact known page and its existing last-row continuation if the one-row
  // check fails transiently. Only a successful empty probe is evidence of exhaustion.
  // Privacy and not-found refusals retain the endpoint's ordinary error behavior.
  try {
    const probe =
      list === 'friends'
        ? await fetchFriends(userId, 1, next)
        : await fetchMembers(list, userId, 1, next);
    return { rows, next: probe.length > 0 ? next : null };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408 &&
      error.status !== 429
    ) {
      throw error;
    }
    return { rows, next, probeUnavailable: true };
  }
}
