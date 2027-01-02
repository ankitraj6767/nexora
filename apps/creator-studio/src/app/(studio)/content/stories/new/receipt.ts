import { isUuid } from '../../post-receipt';
import { instantKey } from '../../scheduled/scheduled-receipt';
import { samePersistedTransitionTime } from '../../persisted-transition-time';
import { isNativeCommunityName } from '../../../communities/[communityId]/presentation-receipt';
export const AUDIENCES = ['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS'] as const;
type StoryAudience = (typeof AUDIENCES)[number];
export type StoryDraft = { textBody: string; audience: StoryAudience | '' };
type StoryBody = { kind: 'TEXT'; textBody: string; audience: StoryAudience };
export type StoryReceipt = { id: string; createdAt: string; expiresAt: string };
function trim(value: string) {
  let start = 0,
    end = value.length;
  while (start < end && value.charCodeAt(start) <= 32) start++;
  while (end > start && value.charCodeAt(end - 1) <= 32) end--;
  return value.slice(start, end);
}
export function storyBody(draft: StoryDraft): StoryBody | null {
  if (
    !draft ||
    !isNativeCommunityName(draft.textBody) ||
    draft.textBody.length > 500 ||
    !draft.audience ||
    !AUDIENCES.some((a) => a === draft.audience)
  )
    return null;
  return { kind: 'TEXT', textBody: trim(draft.textBody), audience: draft.audience };
}
function count(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 && raw <= 2147483647;
}
export function checkedStory(
  raw: unknown,
  owner: string,
  body: StoryBody,
  initial: boolean,
): StoryReceipt | null {
  if (!isUuid(owner) || !raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const v = raw as Record<string, unknown>,
    created = instantKey(v.createdAt),
    expiry = instantKey(v.expiresAt);
  if (
    !isUuid(v.id) ||
    v.authorId !== owner ||
    v.kind !== 'TEXT' ||
    v.textBody !== body.textBody ||
    v.audience !== body.audience ||
    v.media != null ||
    v.background != null ||
    !Array.isArray(v.stickers) ||
    v.stickers.length !== 0 ||
    v.archivedAt != null ||
    v.viewerHasViewed !== true ||
    !count(v.viewCount) ||
    !count(v.reactionCount) ||
    (initial && (v.viewCount !== 0 || v.reactionCount !== 0 || v.viewerReaction != null)) ||
    !created ||
    !expiry ||
    expiry <= created ||
    typeof v.createdAt !== 'string' ||
    typeof v.expiresAt !== 'string'
  )
    return null;
  return { id: v.id, createdAt: v.createdAt, expiresAt: v.expiresAt };
}
export function sameCreatedStory(mutation: StoryReceipt, durable: StoryReceipt) {
  // These are both newly assigned native creation instants, not stale/preflight comparisons.
  return (
    mutation.id === durable.id &&
    samePersistedTransitionTime(mutation.createdAt, durable.createdAt) &&
    samePersistedTransitionTime(mutation.expiresAt, durable.expiresAt)
  );
}
