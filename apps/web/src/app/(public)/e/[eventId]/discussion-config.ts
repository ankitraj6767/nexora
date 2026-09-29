import type { EventView } from '@/lib/types';

/** Entries per page of the event discussion thread, for the server-rendered first page and "load more". */
export const DISCUSSION_PAGE_SIZE = 20;

/**
 * Who may post, derived from the event exactly as `EventDiscussionStanding` decides it on the server: the hosts
 * always (even after cancelling), otherwise somebody invited or who answered GOING or INTERESTED — and nobody
 * but the hosts once the event is cancelled. The server re-checks and answers 403 regardless; this only decides
 * whether a composer that would succeed is offered, and which explanation replaces it.
 */
export type DiscussionStanding = 'manage' | 'post' | 'cancelled' | 'no-stake';

export function discussionStanding(event: EventView): DiscussionStanding {
  if (event.canManage) {
    return 'manage';
  }
  const stake =
    event.viewerInvited || event.viewerRsvp === 'GOING' || event.viewerRsvp === 'INTERESTED';
  if (event.state === 'CANCELLED') {
    return 'cancelled';
  }
  return stake ? 'post' : 'no-stake';
}
