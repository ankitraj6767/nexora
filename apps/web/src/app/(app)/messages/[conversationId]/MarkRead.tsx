'use client';

import { useEffect, useRef } from 'react';
import { markRead } from '../messaging-actions';

/**
 * Marks the conversation read, once, after the messages are on screen.
 *
 * <h2>Why this is a component and not part of the page render</h2>
 * Marking read is a mutation, and a Server Component may not mutate — `revalidatePath` for the page
 * that is currently rendering would loop. Running it on mount is also the more honest trigger: "read"
 * should mean the messages were actually delivered to a screen, not that a request for them was
 * served. A crawler, a prefetch, or a render that the user navigated away from before it painted all
 * fail to reach this, which is correct in every case.
 *
 * <h2>Why the guard is a ref rather than state</h2>
 * `useEffect` runs twice in development under React's strict mode, and this must not fire twice: the
 * second call is harmless server-side (the marker is monotonic, so re-marking the same message writes
 * nothing) but it costs a round trip on every conversation open. A ref survives the
 * double invocation without causing a re-render of its own, which state would.
 *
 * The ref is keyed on the message id, so navigating to a newer message in the same conversation — or
 * receiving one via the poller — marks again as it should.
 *
 * <h2>Failure is silent</h2>
 * Deliberately. There is no user-facing remedy for "we could not clear your unread badge", the badge
 * corrects itself on the next successful open, and an error banner over a conversation the user is
 * reading would be noise about something they never asked for.
 */
export function MarkRead({
  viewerId,
  conversationId,
  throughMessageId,
}: {
  viewerId: string;
  conversationId: string;
  throughMessageId: string;
}) {
  const marked = useRef<string | null>(null);

  useEffect(() => {
    if (marked.current === throughMessageId) {
      return;
    }
    marked.current = throughMessageId;
    void markRead(conversationId, throughMessageId, viewerId).catch(() => undefined);
  }, [conversationId, throughMessageId, viewerId]);

  // Renders nothing. The whole component is one side effect, which is unusual enough to be worth
  // saying out loud rather than hiding the call inside a component that also draws something.
  return null;
}
