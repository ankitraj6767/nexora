import type { CommentView } from '@/lib/types';

/** Stable across equivalent RSC array/object instances, but changes for any viewer-filtered field,
 * row order, nested reply, or server sort/permission change. Never reuse a projection across scopes. */
export function commentThreadFingerprint(
  postId: string,
  sort: string,
  interactive: boolean,
  canComment: boolean,
  canPin: boolean,
  comments: CommentView[],
): string {
  return JSON.stringify(
    [postId, sort, interactive, canComment, canPin, comments],
    (_key, value: unknown) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
      return Object.fromEntries(
        Object.entries(value).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
      );
    },
  );
}
