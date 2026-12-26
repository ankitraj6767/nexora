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
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function validRows(value: unknown): value is ListedAccountView[] {
  if (!Array.isArray(value) || value.length > OWN_LIST_PAGE_SIZE) return false;
  const seen = new Set<string>();
  return value.every((entry: unknown) => {
    if (!entry || typeof entry !== 'object') return false;
    const row = entry as Record<string, unknown>;
    if (
      typeof row.userId !== 'string' ||
      !UUID.test(row.userId) ||
      seen.has(row.userId) ||
      typeof row.since !== 'string' ||
      !Number.isFinite(Date.parse(row.since)) ||
      (row.handle != null && typeof row.handle !== 'string') ||
      (row.displayName != null && typeof row.displayName !== 'string')
    )
      return false;
    seen.add(row.userId);
    return true;
  });
}
function validMutes(rows: ListedAccountView[]): rows is MutedAccountView[] {
  return rows.every((value) => {
    const row = value as Partial<MutedAccountView>;
    return (
      ['ALL', 'FEED', 'NOTIFICATIONS'].includes(row.scope ?? '') &&
      (row.expiresAt == null ||
        (typeof row.expiresAt === 'string' && Number.isFinite(Date.parse(row.expiresAt))))
    );
  });
}
async function fetchRows(kind: OwnListKind, cursor: OwnListCursor | null): Promise<OwnListRow[]> {
  let whole = false;
  const options = {
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
    boundedJsonBytes: 65536,
    onHeaders(headers: Headers) {
      whole =
        !headers.has('content-range') &&
        headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
    },
  };
  const path =
    kind === 'muted'
      ? `/api/v1/graph/mutes?${query(cursor)}`
      : kind === 'restricted'
        ? `/api/v1/graph/restrictions?${query(cursor)}`
        : `/api/v1/graph/close-friends?${query(cursor)}`;
  const rows = await api<unknown>(path, options);
  if (!whole || !validRows(rows)) throw new Error('Own list unavailable');
  if (kind === 'muted') {
    if (!validMutes(rows)) throw new Error('Own list unavailable');
    return rows.map((row) => ({
      userId: row.userId,
      since: row.since,
      summary: summaryOf(row),
      scope: row.scope,
      expiresAt: row.expiresAt ?? null,
    }));
  }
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
