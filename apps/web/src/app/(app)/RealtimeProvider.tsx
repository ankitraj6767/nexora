'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

/**
 * One live connection per tab, shared by everything on the page that wants events.
 *
 * An `EventSource` on `/api/realtime` (the server-side relay; the token never reaches this script). Components
 * register the conversations they show with {@link useConversationChannel}; the stream is reopened with the new
 * set when that changes, which only happens on navigation. Handlers registered with {@link useRealtimeEvents}
 * receive every forwarded frame.
 *
 * `status` is `live` while events flow and `offline` when the relay or gateway is unreachable, so a surface can fall
 * back to polling instead of silently going stale.
 */

export type RealtimeStatus = 'connecting' | 'live' | 'offline';
export interface RealtimeEvent {
  type: 'MSG' | 'TYPING' | 'RECEIPT' | 'NOTIFICATION' | 'ready';
  ch?: string;
  d?: Record<string, unknown>;
}
type Handler = (event: RealtimeEvent) => void;

interface RealtimeContext {
  status: RealtimeStatus;
  addChannel: (conversationId: string) => () => void;
  subscribe: (handler: Handler) => () => void;
}

const Context = createContext<RealtimeContext | null>(null);

const EVENTS = ['MSG', 'TYPING', 'RECEIPT', 'NOTIFICATION', 'ready'] as const;

export function RealtimeProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<RealtimeStatus>('connecting');
  const [conversations, setConversations] = useState<string[]>([]);
  const handlers = useRef(new Set<Handler>());
  const counts = useRef(new Map<string, number>());

  const addChannel = useCallback((conversationId: string) => {
    counts.current.set(conversationId, (counts.current.get(conversationId) ?? 0) + 1);
    setConversations([...counts.current.keys()].sort());
    return () => {
      const left = (counts.current.get(conversationId) ?? 1) - 1;
      if (left <= 0) {
        counts.current.delete(conversationId);
      } else {
        counts.current.set(conversationId, left);
      }
      setConversations([...counts.current.keys()].sort());
    };
  }, []);

  const subscribe = useCallback((handler: Handler) => {
    handlers.current.add(handler);
    return () => {
      handlers.current.delete(handler);
    };
  }, []);

  const key = conversations.join(',');
  useEffect(() => {
    if (typeof EventSource === 'undefined') {
      setStatus('offline');
      return;
    }
    const source = new EventSource(`/api/realtime${key ? `?c=${encodeURIComponent(key)}` : ''}`);
    let failures = 0;
    setStatus('connecting');
    const dispatch = (type: RealtimeEvent['type']) => (message: MessageEvent<string>) => {
      let payload: { ch?: string; d?: Record<string, unknown> } = {};
      try {
        payload = JSON.parse(message.data) as typeof payload;
      } catch {
        // Not JSON; the event name alone is still meaningful.
      }
      if (type === 'ready') {
        failures = 0;
        setStatus('live');
      }
      for (const handler of handlers.current) {
        handler({ type, ...payload });
      }
    };
    for (const type of EVENTS) {
      source.addEventListener(type, dispatch(type) as EventListener);
    }
    source.addEventListener('unavailable', () => setStatus('offline'));
    source.onerror = () => {
      // EventSource reconnects by itself (after `retry`). Two failures in a row without a READY between them
      // means the relay or gateway is down, and surfaces should poll until it is back.
      failures += 1;
      if (failures >= 2) {
        setStatus('offline');
      }
    };
    return () => source.close();
  }, [key]);

  const value = useMemo(() => ({ status, addChannel, subscribe }), [status, addChannel, subscribe]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

/** Subscribes the page's stream to one conversation for as long as the caller is mounted. */
export function useConversationChannel(conversationId: string): RealtimeStatus {
  const context = useContext(Context);
  const addChannel = context?.addChannel;
  useEffect(() => addChannel?.(conversationId), [addChannel, conversationId]);
  return context?.status ?? 'offline';
}

/** Receives every forwarded event while mounted. The handler may change between renders. */
export function useRealtimeEvents(handler: Handler): RealtimeStatus {
  const context = useContext(Context);
  const latest = useRef(handler);
  latest.current = handler;
  const subscribe = context?.subscribe;
  useEffect(() => subscribe?.((event) => latest.current(event)), [subscribe]);
  return context?.status ?? 'offline';
}
