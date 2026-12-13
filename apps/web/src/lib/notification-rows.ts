/**
 * Pure rules for rendering notification rows that need more than the category and actor name.
 *
 * Kept free of React and of the translator so they can be unit-tested; the page passes the returned key and
 * values straight to `t`.
 */

/** Anchor of the discussion section on the event page (`EventDiscussion.tsx`). */
export const EVENT_DISCUSSION_ANCHOR = 'discussion-heading';

export type EventDiscussionCopy =
  | { key: 'notifications.eventDiscussion'; values: { name: string; event: string } }
  | {
      key: 'notifications.eventDiscussionGrouped';
      values: { name: string; event: string; count: number };
    }
  | { key: 'notifications.category.EVENT_DISCUSSION'; values: { name: string } };

/**
 * "X posted in <event>", "X and N others posted in <event>", or — when the event title could not be read (the
 * event was deleted, or this viewer can no longer see it) — the generic "X posted in an event you host".
 *
 * @param actorCount the group's distinct authors, when the row is grouped and the group could be read
 */
export function eventDiscussionCopy(
  name: string,
  eventTitle: string | undefined,
  actorCount: number | undefined,
): EventDiscussionCopy {
  const title = eventTitle?.trim();
  if (!title) {
    return { key: 'notifications.category.EVENT_DISCUSSION', values: { name } };
  }
  const others = actorCount !== undefined && Number.isFinite(actorCount) ? actorCount - 1 : 0;
  if (others > 0) {
    return {
      key: 'notifications.eventDiscussionGrouped',
      values: { name, event: title, count: others },
    };
  }
  return { key: 'notifications.eventDiscussion', values: { name, event: title } };
}

/** Where an `EVENT_DISCUSSION` row opens: the event's discussion section, or nowhere without a target. */
export function eventDiscussionHref(targetType?: string, targetId?: string): string | null {
  if (targetType !== 'EVENT' || !targetId) {
    return null;
  }
  return `/e/${encodeURIComponent(targetId)}#${EVENT_DISCUSSION_ANCHOR}`;
}

const NOTIFICATION_TARGET_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Navigation only for an explicitly supplied conversation UUID, never an inferred or fallback target. */
export function messageConversationHref(targetType?: string, targetId?: string): string | null {
  return targetType === 'CONVERSATION' &&
    typeof targetId === 'string' &&
    NOTIFICATION_TARGET_ID.test(targetId)
    ? `/messages/${targetId}`
    : null;
}

/** Only a story mention carrying an exact story UUID can link to the existing private viewer. */
export function storyMentionHref(
  category: string,
  targetType?: string,
  targetId?: string,
): string | null {
  return category === 'MENTION' &&
    targetType === 'STORY' &&
    typeof targetId === 'string' &&
    NOTIFICATION_TARGET_ID.test(targetId)
    ? `/stories/view/${targetId}`
    : null;
}
