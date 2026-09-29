'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useT } from '@/i18n/client';
import { blockedRevealKey } from '@/lib/blocked-messages';

/**
 * A group message from an account the viewer blocked, collapsed until they ask to see it.
 *
 * Collapsed, the row is only a label and a "Show" button — no reply, reaction, forward or report actions, so
 * nobody interacts with a message they have not read. Revealing renders the full bubble (with its actions) and is
 * remembered in `sessionStorage` for this browser session only; the next session starts collapsed again.
 */
export function BlockedMessageGate({
  messageId,
  isOwn,
  children,
}: {
  messageId: string;
  isOwn: boolean;
  children: ReactNode;
}) {
  const t = useT();
  const [revealed, setRevealed] = useState(false);

  // After mount: sessionStorage does not exist during the server render.
  useEffect(() => {
    try {
      if (sessionStorage.getItem(blockedRevealKey(messageId)) === '1') {
        setRevealed(true);
      }
    } catch {
      // Storage disabled: the reveal simply does not outlive this render.
    }
  }, [messageId]);

  if (revealed) {
    return <>{children}</>;
  }

  const reveal = () => {
    setRevealed(true);
    try {
      sessionStorage.setItem(blockedRevealKey(messageId), '1');
    } catch {
      // As above.
    }
  };

  return (
    <div className={`flex ${isOwn ? 'justify-end' : 'justify-start'}`}>
      <p className="flex max-w-message items-center gap-8 rounded-lg border border-dashed border-border px-12 py-4 text-xs text-text-subtle">
        <span>{t('messages.fromBlockedAccount')}</span>
        <button
          type="button"
          onClick={reveal}
          aria-label={t('messages.fromBlockedShowLabel')}
          className="nx-focusable min-h-tap rounded-sm px-8 font-medium text-accent hover:underline"
        >
          {t('messages.fromBlockedShow')}
        </button>
      </p>
    </div>
  );
}
