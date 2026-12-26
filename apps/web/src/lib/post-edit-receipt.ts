import type { EditPostRequest, PostView } from './types';

export type PostEditScope = {
  postId: string;
  viewerId: string;
  authorPageId?: string;
  state: NonNullable<PostView['state']>;
  previousEditedAt?: string | null;
};

// Jackson Instant is UTC and can carry precision past milliseconds. Compare exact ordered revisions.
function instant(value: string | undefined): [number, number] | null {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(value ?? '');
  if (!match) return null;
  const seconds = Date.parse(`${match[1]}Z`);
  if (!Number.isFinite(seconds) || new Date(seconds).toISOString().slice(0, 19) !== match[1])
    return null;
  return [seconds, Number((match[2] ?? '').padEnd(9, '0'))];
}

function newerRevision(after: string | undefined, before: string | null | undefined): boolean {
  const next = instant(after);
  if (!next) return false;
  if (before == null) return true;
  const prior = instant(before);
  return Boolean(prior && (next[0] > prior[0] || (next[0] === prior[0] && next[1] > prior[1])));
}

/** Page bylines intentionally omit the editor's personal identity. isOwn is the
 * authenticated actor's author receipt, scoped to the exact expected page identity. */
export function confirmedOwnPostAuthor(
  post: PostView,
  viewerId: string,
  expectedPageId?: string,
): boolean {
  if (post.isOwn !== true) return false;
  return expectedPageId === undefined
    ? post.authorPage == null && post.authorId === viewerId
    : post.authorId == null && post.authorPage?.pageId === expectedPageId;
}

/** The exact author's committed sparse edit, including clear flags and canonical body normalization. */
export function confirmedPostEditReceipt(
  post: PostView | null | undefined,
  scope: PostEditScope,
  change: EditPostRequest,
): post is PostView {
  if (
    post?.id !== scope.postId ||
    !confirmedOwnPostAuthor(post, scope.viewerId, scope.authorPageId) ||
    post.state !== scope.state ||
    !Array.isArray(post.entities) ||
    post.entities.some(
      (entity) =>
        !entity ||
        typeof entity.kind !== 'string' ||
        !Number.isSafeInteger(entity.start) ||
        !Number.isSafeInteger(entity.end) ||
        entity.start < 0 ||
        entity.end <= entity.start,
    ) ||
    (post.body != null && typeof post.body !== 'string')
  )
    return false;
  // Scheduled posts are intentionally not marked edited until publication. Do not invent a timestamp.
  if (
    scope.state === 'SCHEDULED'
      ? post.editedAt != null
      : !newerRevision(post.editedAt, scope.previousEditedAt)
  )
    return false;
  if (change.body !== undefined && post.body !== change.body.trim().replace(/\n{3,}/g, '\n\n'))
    return false;
  if (change.clearLocation && (post.location != null || post.locationName != null)) return false;
  if (
    change.location?.name !== undefined &&
    ((post.location?.name ?? post.locationName) !== change.location.name ||
      (post.location?.name != null &&
        post.locationName != null &&
        post.location.name !== post.locationName))
  )
    return false;
  if (change.clearFeeling && post.feeling != null) return false;
  if (change.feeling !== undefined && post.feeling !== change.feeling) return false;
  return true;
}
