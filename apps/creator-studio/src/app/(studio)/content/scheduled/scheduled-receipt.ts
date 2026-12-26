import type { Audience } from '@/lib/types';
import { isUuid } from '../post-receipt';

const AUDIENCES: readonly Audience[] = [
  'PUBLIC',
  'FOLLOWERS',
  'FRIENDS',
  'CLOSE_FRIENDS',
  'PRIVATE',
  'CUSTOM',
];

function record(raw: unknown): Record<string, unknown> | null {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

export function instantKey(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return null;
  // Date.parse can normalize impossible dates and discard fractional precision. Reject impossible
  // calendar values and compare the full UTC instant, including any returned sub-millisecond digits.
  if (new Date(value).toISOString().slice(0, 19) !== match[1]) return null;
  return `${match[1]}.${(match[2] ?? '').padEnd(9, '0')}Z`;
}

export function validScheduledInstant(value: unknown): string | null {
  return typeof value === 'string' && instantKey(value) ? value : null;
}

/** Browser schedule inputs have millisecond precision; never silently round a crafted finer instant. */
export function absoluteInstant(value: unknown): string | null {
  const key = instantKey(value);
  return key?.slice(23, 29) === '000000' ? new Date(key).toISOString() : null;
}

export interface OwnedScheduledPost {
  postId: string;
  authorId: string;
  audience: Audience;
  scheduledFor: string;
}

export type ScheduledMutationReceipt =
  | { postId: string; state: 'SCHEDULED'; scheduledFor: string; audience: Audience }
  | { postId: string; state: 'PUBLISHED'; audience: Audience };

function ownedPersonalPost(raw: unknown, postId: string, authorId: string) {
  const post = record(raw);
  if (
    !post ||
    !isUuid(post.id) ||
    post.id.toLowerCase() !== postId.toLowerCase() ||
    post.isOwn !== true ||
    !isUuid(post.authorId) ||
    post.authorId.toLowerCase() !== authorId.toLowerCase() ||
    post.authorPage != null ||
    post.communityId != null ||
    post.archivedAt != null ||
    post.pendingApproval !== false ||
    typeof post.audience !== 'string' ||
    !(AUDIENCES as readonly string[]).includes(post.audience)
  ) {
    return null;
  }
  return { post, audience: post.audience as Audience };
}

/** The current owner view is only used as a private identity/audience check before a write. */
export function currentOwnedSchedule(
  raw: unknown,
  postId: string,
  authorId: string,
): OwnedScheduledPost | null {
  const parsed = ownedPersonalPost(raw, postId, authorId);
  const scheduledFor = validScheduledInstant(parsed?.post.scheduledFor);
  return parsed?.post.state === 'SCHEDULED' && scheduledFor
    ? { postId, authorId, audience: parsed.audience, scheduledFor }
    : null;
}

/** Match the exact existing author/post/audience and the requested resulting state. */
export function checkedScheduledMutation(
  raw: unknown,
  original: OwnedScheduledPost,
  requestedFor?: string,
): ScheduledMutationReceipt | null {
  const parsed = ownedPersonalPost(raw, original.postId, original.authorId);
  if (parsed?.audience !== original.audience) return null;
  if (requestedFor) {
    const expected = instantKey(requestedFor);
    return expected !== null &&
      parsed.post.state === 'SCHEDULED' &&
      instantKey(parsed.post.scheduledFor) === expected
      ? {
          postId: original.postId,
          state: 'SCHEDULED',
          scheduledFor: requestedFor,
          audience: parsed.audience,
        }
      : null;
  }
  return parsed.post.state === 'PUBLISHED' && parsed.post.scheduledFor == null
    ? { postId: original.postId, state: 'PUBLISHED', audience: parsed.audience }
    : null;
}
