import type { Audience } from '@/lib/types';
import { matchingPlaceReceipt } from './place-draft';
import type { PostPrivacy } from './post-privacy';
import { exactPollReceipt, type PollDraft } from './poll-draft';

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
  mediaIds?: readonly string[];
  poll?: PollDraft;
  privacy?: PostPrivacy;
  placeName?: string;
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
    // PostService normalises body text; an omitted media-only caption may be absent/null/empty.
    (expected.body
      ? post.body !== expected.body.replace(/\n{3,}/g, '\n\n')
      : post.body != null && post.body !== '') ||
    post.communityId != null
  ) {
    return null;
  }

  // The backend can omit an unavailable asset. Never clear the draft or claim a complete
  // publication unless every selected asset appears in the returned order, and none were added.
  const selected = expected.mediaIds ?? [];
  const actual = post.media ?? [];
  if (
    !Array.isArray(actual) ||
    actual.length !== selected.length ||
    actual.some((media, index) => record(media)?.id !== selected[index])
  ) {
    return null;
  }

  if (
    expected.poll
      ? !exactPollReceipt(post, expected.poll)
      : post.poll != null || post.kind === 'POLL'
  )
    return null;

  if (
    expected.privacy &&
    (post.replySettings !== expected.privacy.replySettings ||
      post.allowReshare !== expected.privacy.allowReshare)
  )
    return null;

  if (!matchingPlaceReceipt(post.location, expected.placeName)) return null;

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
