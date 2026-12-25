import type { Audience } from '@/lib/types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** The authenticated own profile is an independent identity read, not a hidden input. */
export function ownAuthorId(raw: unknown): string | null {
  const profile = record(raw);
  return profile?.isSelf === true && isUuid(profile.userId) ? profile.userId : null;
}

export type ExpectedPost = {
  body: string;
  audience: Audience;
  scheduledFor?: string;
} & ({ authorId: string; authorPageId?: never } | { authorPageId: string; authorId?: never });

/**
 * A create receipt must match the exact validated identity, audience and publication state.
 * A malformed or mismatched response is not proof that a write was rejected or accepted.
 */
export function checkedPostReceipt(
  raw: unknown,
  expected: ExpectedPost,
): { createdId: string; scheduledFor?: string } | null {
  const post = record(raw);
  if (
    !post ||
    !isUuid(post.id) ||
    post.isOwn !== true ||
    post.audience !== expected.audience ||
    // PostService.normaliseBody collapses long runs of newlines after trimming.
    post.body !== expected.body.replace(/\n{3,}/g, '\n\n') ||
    post.communityId != null
  ) {
    return null;
  }

  if (expected.authorPageId) {
    const page = record(post.authorPage);
    if (post.authorId != null || page?.pageId !== expected.authorPageId) return null;
  } else if (post.authorPage != null || post.authorId !== expected.authorId) {
    return null;
  }

  if (expected.scheduledFor) {
    if (
      post.state !== 'SCHEDULED' ||
      typeof post.scheduledFor !== 'string' ||
      Date.parse(post.scheduledFor) !== Date.parse(expected.scheduledFor)
    ) {
      return null;
    }
    return { createdId: post.id, scheduledFor: expected.scheduledFor };
  }
  return post.state === 'PUBLISHED' && post.scheduledFor == null ? { createdId: post.id } : null;
}
