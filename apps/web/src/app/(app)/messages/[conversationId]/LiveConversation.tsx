'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useConversationChannel, useRealtimeEvents } from '../../RealtimeProvider';
import { ConversationPoller } from './ConversationPoller';

/**
 * Keeps an open conversation current.
 *
 * Live: a new message, a typing signal or a read receipt on this conversation re-renders the page (bundled, so a
 * burst is one refresh). A typing signal also schedules a second refresh a few seconds later, because the server
 * sends no "stopped typing" and the indicator should not outlive the signal. After every (re)connection the page
 * refreshes once, since the gateway keeps no backlog and anything sent while disconnected would otherwise be missed.
 *
 * Offline (relay or gateway unreachable): falls back to {@link ConversationPoller}, so the page never silently
 * stops updating.
 */
const BUNDLE_MS = 250;
const TYPING_EXPIRY_MS = 6500;

export function LiveConversation({
  conversationId,
  viewerId,
}: {
  conversationId: string;
  viewerId: string;
}) {
  const router = useRouter();
  const status = useConversationChannel(conversationId);
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const typingExpiry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const channel = `conversation:${conversationId}`;

  const refresh = () => {
    if (pending.current !== undefined) return;
    pending.current = setTimeout(() => {
      pending.current = undefined;
      router.refresh();
    }, BUNDLE_MS);
  };

  useRealtimeEvents((event) => {
    if (event.type === 'ready') {
      refresh();
      return;
    }
    if (event.ch !== channel) {
      return;
    }
    if (event.type === 'MSG' || event.type === 'RECEIPT') {
      // Our own acknowledged read changes the inbox marker, not another participant's visible receipt.
      // Avoid reminting the history link or racing a current navigation for that self-generated frame.
      if (event.type === 'RECEIPT' && event.d?.userId === viewerId && event.d?.state === 'READ')
        return;
      refresh();
    } else if (event.type === 'TYPING') {
      refresh();
      clearTimeout(typingExpiry.current);
      typingExpiry.current = setTimeout(() => router.refresh(), TYPING_EXPIRY_MS);
    }
  });

  useEffect(
    () => () => {
      clearTimeout(pending.current);
      clearTimeout(typingExpiry.current);
    },
    [],
  );

  return (
    <>
      <span data-testid="realtime-status" data-status={status} hidden />
      {status === 'offline' ? <ConversationPoller /> : null}
    </>
  );
}
