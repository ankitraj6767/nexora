'use client';

import { useEffect, useRef, useState } from 'react';
import { useReactionViewer } from '@/app/_post/reactions';
import { useLocale } from '@/i18n/client';
import { relativeTime } from '@/lib/format';
import type { DirectPresenceScope, PresenceSignal } from '@/lib/direct-presence';
import { fetchDirectPresence, startDirectPresence } from './direct-presence-read';

export function DirectPresence({ scope }: { scope: DirectPresenceScope }) {
  const { t, formatLocale } = useLocale();
  const viewer = useReactionViewer();
  const original = useRef(scope);
  const retired = useRef(false);
  if (
    viewer !== original.current.owner ||
    scope.owner !== original.current.owner ||
    scope.conversationId !== original.current.conversationId ||
    scope.peerId !== original.current.peerId
  )
    retired.current = true;
  const available = !retired.current;
  const [signal, setSignal] = useState<PresenceSignal | null>(null);
  useEffect(() => {
    if (!available) return;
    return startDirectPresence({
      scope: original.current,
      document,
      read: fetchDirectPresence,
      retired: () => retired.current,
      apply(receipt) {
        if (retired.current) return;
        if (receipt.kind === 'retired') retired.current = true;
        setSignal(receipt.kind === 'ready' ? receipt.signal : null);
      },
    });
  }, [available]);
  if (!available || !signal) return null;
  return (
    <p className="truncate text-xs text-text-muted">
      {'online' in signal ? (
        t('messages.presenceOnline')
      ) : (
        <time dateTime={signal.lastSeen}>
          {t('messages.presenceLastActive', { time: relativeTime(signal.lastSeen, formatLocale) })}
        </time>
      )}
    </p>
  );
}
