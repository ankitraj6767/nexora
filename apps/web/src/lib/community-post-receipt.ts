import type { PostView } from './types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Use the write response, not the review setting of the page on which the author started typing. */
export function communityPostReceipt(
  post: PostView | null | undefined,
  communityId: string,
): { pendingApproval: true } | { pendingApproval: false; publishedPost: PostView } | null {
  if (!post) return null;
  if (
    post.communityId !== communityId ||
    post.isOwn !== true ||
    typeof post.id !== 'string' ||
    !UUID.test(post.id) ||
    typeof post.authorId !== 'string' ||
    !UUID.test(post.authorId)
  ) {
    return null;
  }
  if (post.pendingApproval === true && post.state === 'PENDING_APPROVAL') {
    return { pendingApproval: true };
  }
  if (
    post.pendingApproval === false &&
    post.state === 'PUBLISHED' &&
    typeof post.body === 'string' &&
    post.body.trim() !== '' &&
    Array.isArray(post.entities) &&
    typeof post.createdAt === 'string' &&
    Number.isFinite(Date.parse(post.createdAt))
  ) {
    return { pendingApproval: false, publishedPost: post };
  }
  return null;
}

/** Only fill the gap for an exact author/current timeline while its server list catches up. */
export function receiptPosts(
  received: readonly PostView[],
  scope: { communityId: string; authorId: string; newestPageAvailable: boolean },
  canonicalIds: ReadonlySet<string>,
): PostView[] {
  if (!scope.newestPageAvailable) return [];
  return received.filter(
    (post) =>
      post.communityId === scope.communityId &&
      post.authorId === scope.authorId &&
      post.isOwn === true &&
      post.state === 'PUBLISHED' &&
      post.pendingApproval === false &&
      !canonicalIds.has(post.id),
  );
}
