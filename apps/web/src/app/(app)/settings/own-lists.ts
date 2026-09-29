import { api } from '@/lib/api';
import type { ListedAccountView, MuteScope, MutedAccountView, ProfileSummary } from '@/lib/types';

/**
 * One page of the caller's own muted, restricted or close-friends list, shared by the first render and
 * "Load more".
 *
 * <h2>Own lists only</h2>
 * The three endpoints take no account id: `GET /graph/mutes`, `/graph/restrictions` and `/graph/close-friends`
 * always answer for the session's own account, so there is nothing here that could ask for anybody else's.
 *
 * <h2>Names arrive with the rows, and are sometimes withheld</h2>
 * Unlike the block list these come back hydrated. `handle` is null when the profile gate now withholds the
 * account — it has blocked you, gone private to you, or gone — and the row is still returned so it can be
 * undone. It renders through `PersonRow`'s unavailable branch, while the undo control stays keyed by `userId`.
 *
 * <h2>When there is a next page</h2>
 * The server never drops a row from these lists after the fetch, so a short page is the last one. A full page
 * offers "Load more", which may come back empty; that is reported as the end.
 */

export type OwnListKind = 'muted' | 'restricted' | 'closeFriends';

export interface OwnListRow {
  userId: string;
  since: string;
  /** Absent when the server withheld the name. */
  summary?: ProfileSummary;
  /** Mutes only. */
  scope?: MuteScope;
  /** Mutes only; absent for an open-ended mute. */
  expiresAt?: string | null;
}

export interface OwnListCursor {
  /** ISO instant: the last row's `since`. */
  before: string;
  /** The last row's `userId`. */
  beforeId: string;
}

export interface OwnListPage {
  rows: OwnListRow[];
  next: OwnListCursor | null;
}

export const OWN_LIST_PAGE_SIZE = 50;

function query(cursor: OwnListCursor | null): string {
  const params = new URLSearchParams({ limit: String(OWN_LIST_PAGE_SIZE) });
  if (cursor) {
    params.set('before', cursor.before);
    params.set('beforeId', cursor.beforeId);
  }
  return params.toString();
}

function summaryOf(row: ListedAccountView): ProfileSummary | undefined {
  if (!row.handle) {
    return undefined;
  }
  return {
    userId: row.userId,
    handle: row.handle,
    displayName: row.displayName ?? undefined,
    // Not carried by these views. False rather than guessed.
    verified: false,
  };
}

/*
 * The paths are written out per list rather than interpolated, so each endpoint stays greppable and
 * `scripts/verify-web-endpoints.sh` can check it exists on the server.
 */
async function fetchRows(kind: OwnListKind, cursor: OwnListCursor | null): Promise<OwnListRow[]> {
  if (kind === 'muted') {
    const rows = await api<MutedAccountView[]>(`/api/v1/graph/mutes?${query(cursor)}`);
    return rows.map((row) => ({
      userId: row.userId,
      since: row.since,
      summary: summaryOf(row),
      scope: row.scope,
      expiresAt: row.expiresAt ?? null,
    }));
  }
  const rows =
    kind === 'restricted'
      ? await api<ListedAccountView[]>(`/api/v1/graph/restrictions?${query(cursor)}`)
      : await api<ListedAccountView[]>(`/api/v1/graph/close-friends?${query(cursor)}`);
  return rows.map((row) => ({ userId: row.userId, since: row.since, summary: summaryOf(row) }));
}

/**
 * Reads one page.
 *
 * @throws ApiError as the endpoint does
 */
export async function fetchOwnListPage(
  kind: OwnListKind,
  cursor: OwnListCursor | null,
): Promise<OwnListPage> {
  const rows = await fetchRows(kind, cursor);
  const last = rows.at(-1);
  const next =
    last && rows.length >= OWN_LIST_PAGE_SIZE
      ? { before: last.since, beforeId: last.userId }
      : null;
  return { rows, next };
}
