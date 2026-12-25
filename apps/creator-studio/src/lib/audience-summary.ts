import type { Page, PageView } from './types';

/** The current /pages/mine API bounds its response to 50 rows. */
export const MANAGED_PAGE_LIMIT = 50;

/** An absent or invalid count is unavailable, not a measured zero. */
export function availableCount(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value))) {
    return null;
  }
  const count = Number(value);
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

/** Sum only if each count is actually available. No lower-bound masquerades as a total. */
export function followerRelationships(counts: readonly (number | null)[]): number | null {
  let total = 0;
  for (const count of counts) {
    if (count === null) {
      return null;
    }
    total += count;
  }
  return availableCount(total);
}

/** Summarize the listed page rows, not an account's potentially larger set of managed pages. */
export function listedPageAudience(result: Page<Pick<PageView, 'followerCount'>> | null): {
  pageCount: number | null;
  followers: number | null;
} {
  if (result === null) {
    return { pageCount: null, followers: null };
  }
  return {
    pageCount: result.items.length,
    followers: followerRelationships(
      result.items.map((page) => availableCount(page.followerCount)),
    ),
  };
}
