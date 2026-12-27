import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import type { AccountState, AdminAccount } from '@/lib/types';
import { isUuid } from '@/lib/validate';
import { checkedAdminAccount } from './[userId]/account-detail-read';

export const ACCOUNT_SEARCH_PAGE_SIZE = 25;
const NATIVE_LIMIT = ACCOUNT_SEARCH_PAGE_SIZE + 1;
export const SEARCH_STATES: readonly AccountState[] = [
  'ACTIVE',
  'PENDING_VERIFICATION',
  'DEACTIVATED',
  'SUSPENDED',
  'BANNED',
  'DELETION_PENDING',
  'DELETED',
];
export type SearchAccount = Pick<
  AdminAccount,
  'userId' | 'handle' | 'displayName' | 'state' | 'staff' | 'createdAt' | 'lastActiveAt'
>;
export type AccountSearchPage = { items: SearchAccount[]; nextBefore: string | null };
const uuid = (raw: unknown): raw is string => typeof raw === 'string' && isUuid(raw);
export const validSearchState = (raw: string | undefined): raw is AccountState | undefined =>
  raw === undefined || SEARCH_STATES.includes(raw as AccountState);

/** Native account search is an ordered bare array, not a signed Page. Lookahead proves a next boundary. */
export function checkedAccountSearch(
  raw: unknown,
  state?: AccountState,
  before?: string,
): AccountSearchPage | null {
  if (
    !validSearchState(state) ||
    (before !== undefined && !uuid(before)) ||
    !Array.isArray(raw) ||
    raw.length > NATIVE_LIMIT
  )
    return null;
  const rows: SearchAccount[] = [];
  let prior = before?.toLowerCase();
  for (const value of raw as unknown[]) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
    const candidate = (value as Record<string, unknown>).userId;
    if (!uuid(candidate)) return null;
    const account = checkedAdminAccount(value, candidate);
    if (
      !account ||
      (state !== undefined && account.state !== state) ||
      (prior !== undefined && candidate.toLowerCase() >= prior)
    )
      return null;
    prior = candidate.toLowerCase();
    rows.push({
      userId: account.userId,
      handle: account.handle,
      displayName: account.displayName,
      state: account.state,
      staff: account.staff,
      createdAt: account.createdAt,
      lastActiveAt: account.lastActiveAt,
    });
  }
  const items = rows.slice(0, ACCOUNT_SEARCH_PAGE_SIZE);
  return {
    items,
    nextBefore: rows.length === NATIVE_LIMIT ? (items.at(-1)?.userId ?? null) : null,
  };
}
export async function readAccountSearch(
  term: string,
  state?: string,
  before?: string,
): Promise<Read<AccountSearchPage>> {
  if (term.trim().length < 2)
    return { status: 'error', message: 'Enter at least two characters to search.' };
  if (!validSearchState(state))
    return {
      status: 'error',
      message:
        'The selected account state filter is invalid. Choose a valid state before searching.',
    };
  if (before !== undefined && !uuid(before))
    return {
      status: 'error',
      message: 'The requested account search page is invalid. Return to the first page.',
    };
  const query = new URLSearchParams({ q: term.trim() });
  if (state !== undefined) query.set('state', state);
  if (before !== undefined) query.set('before', before);
  query.set('limit', String(NATIVE_LIMIT));
  try {
    const data = checkedAccountSearch(
      await api<unknown>(`/api/v1/admin/users?${query.toString()}`, {
        expectedStatus: 200,
        cache: 'no-store',
      }),
      state,
      before,
    );
    return data === null
      ? {
          status: 'error',
          message: 'The server returned an unconfirmed account search page. Try again.',
        }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'The account search is unavailable. Try again.' };
  }
}
