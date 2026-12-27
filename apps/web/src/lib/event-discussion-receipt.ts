import type { Page, PostView } from './types';
import { isoInstant } from './event-create-receipt';
import { canonicalCommentBody } from './comment-receipt';
import { isEventViewerId } from './event-list-position';
export const DISCUSSION_LIMIT = 20;
export type DiscussionViewer = string | null;
export function discussionCursor(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(value);
}
export function exactDiscussionPage(
  value: unknown,
  viewer: DiscussionViewer,
  currentCursor?: string,
): Page<PostView> | null {
  const page = value as Page<PostView> | null;
  if (
    (viewer !== null && !isEventViewerId(viewer)) ||
    !Array.isArray(page?.items) ||
    page.items.length > DISCUSSION_LIMIT ||
    page.totalCount !== null ||
    (page.nextCursor !== null && !discussionCursor(page.nextCursor)) ||
    (currentCursor !== undefined && currentCursor === page.nextCursor)
  )
    return null;
  const ids = new Set<string>();
  for (const post of page.items) {
    if (
      !post ||
      !isEventViewerId(post.id) ||
      ids.has(post.id) ||
      !isEventViewerId(post.authorId) ||
      post.authorPage != null ||
      post.state !== 'PUBLISHED' ||
      post.pendingApproval !== false ||
      post.archivedAt != null ||
      typeof post.isOwn !== 'boolean' ||
      (post.isOwn && (viewer === null || post.authorId !== viewer)) ||
      (viewer !== null && post.authorId === viewer && !post.isOwn) ||
      !isoInstant(post.createdAt)
    )
      return null;
    ids.add(post.id);
  }
  return { items: page.items, nextCursor: page.nextCursor, totalCount: null };
}
export function discussionText(body: unknown): string | null {
  if (typeof body !== 'string') return null;
  const normalized = canonicalCommentBody(body);
  return normalized && Array.from(normalized).length <= 5000 ? normalized : null;
}
export function confirmedDiscussionPost(
  post: PostView | undefined,
  viewerId: string,
  body: string,
): post is PostView {
  return (
    !!post &&
    isEventViewerId(post.id) &&
    post.authorId === viewerId &&
    post.isOwn === true &&
    post.authorPage == null &&
    post.body === discussionText(body) &&
    post.state === 'PUBLISHED' &&
    post.allowReshare === false &&
    post.communityId == null &&
    post.pendingApproval === false &&
    post.archivedAt == null &&
    post.communityRemoval == null &&
    post.originalPost == null &&
    post.poll == null &&
    (!post.media || post.media.length === 0) &&
    isoInstant(post.createdAt) !== null
  );
}
