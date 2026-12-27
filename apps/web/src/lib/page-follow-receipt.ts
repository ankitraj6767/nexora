import type { PageView } from './types';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export function isPageFollowId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}
export type PageFollowReceipt = { pageId: string; following: boolean; followerCount: number };
export function exactPageFollowReceipt(
  page: PageView | undefined,
  pageId: string,
  desired?: boolean,
): PageFollowReceipt | null {
  if (
    !isPageFollowId(pageId) ||
    page?.id !== pageId ||
    page.state !== 'PUBLISHED' ||
    page.viewerRole != null ||
    typeof page.viewerFollows !== 'boolean' ||
    (desired !== undefined && page.viewerFollows !== desired) ||
    !Number.isSafeInteger(page.followerCount) ||
    page.followerCount < 0
  )
    return null;
  return { pageId, following: page.viewerFollows, followerCount: page.followerCount };
}
