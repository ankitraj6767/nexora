import type { PostView } from './types';
import type { ModerationScope } from './community-moderation-receipt';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type PinScope = ModerationScope & { postId: string; pinned: boolean };
export type PinExpectation =
  | { kind: 'pin'; postId: string; ids: string[] }
  | { kind: 'unpin'; postId: string };
export function exactLiveCommunityPost(
  post: unknown,
  communityId: string,
  expectedId?: string,
): post is PostView {
  const value = post as PostView | undefined;
  return Boolean(
    typeof value?.id === 'string' &&
      UUID.test(value.id) &&
      (expectedId === undefined || value.id === expectedId) &&
      value.communityId === communityId &&
      value.state === 'PUBLISHED' &&
      value.pendingApproval === false &&
      value.archivedAt == null &&
      value.authorPage == null,
  );
}
/** Visible rows only. The server can withhold some pinned posts from this particular reader,
 * so the length of this array is not the actual moderation cap. */
export function visiblePinIds(value: unknown, communityId: string): string[] | null {
  if (!Array.isArray(value) || value.length > 10) return null;
  const ids: string[] = [];
  for (const raw of value as unknown[]) {
    if (!exactLiveCommunityPost(raw, communityId) || ids.includes(raw.id)) return null;
    ids.push(raw.id);
  }
  return ids;
}
export function pinExpectationMet(expectation: PinExpectation, visible: string[] | null): boolean {
  if (!visible) return false;
  return expectation.kind === 'unpin'
    ? !visible.includes(expectation.postId)
    : visible.length === expectation.ids.length &&
        visible.every((id, index) => id === expectation.ids[index]);
}
