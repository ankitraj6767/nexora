'use client';

import { useOptimistic, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { reactToMessage, unreactToMessage } from '../messaging-actions';

/** The configured set (`reactions_type`), in its sort order. Labels are what screen readers announce. */
const REACTIONS: readonly { key: string; glyph: string; label: MessageKey }[] = [
  { key: 'LIKE', glyph: '👍', label: 'post.reactions.LIKE' },
  { key: 'LOVE', glyph: '❤️', label: 'post.reactions.LOVE' },
  { key: 'LAUGH', glyph: '😂', label: 'messages.reactionLaugh' },
  { key: 'WOW', glyph: '😮', label: 'post.reactions.WOW' },
  { key: 'SAD', glyph: '😢', label: 'post.reactions.SAD' },
  { key: 'SUPPORT', glyph: '🤝', label: 'post.reactions.SUPPORT' },
];

/**
 * React to a message. Optimistic — a reaction is safe and reversible (brief §81) — and rolled back by
 * `useOptimistic` when the transition ends if the server refused.
 *
 * Choosing the reaction you already have removes it, which is what every messaging product does and what a
 * toggle button's `aria-pressed` tells a screen reader to expect.
 */
export function MessageReactions({
  conversationId,
  messageId,
  count,
  own,
  isOwnMessage,
}: {
  conversationId: string;
  messageId: string;
  count: number;
  own?: string;
  isOwnMessage: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const [state, apply] = useOptimistic({ count, own }, (current, next: string | undefined) => ({
    count: current.count + (next ? 1 : 0) - (current.own ? 1 : 0),
    own: next,
  }));

  const choose = (key: string) => {
    setError(null);
    setOpen(false);
    const next = state.own === key ? undefined : key;
    startTransition(async () => {
      apply(next);
      const result = next
        ? await reactToMessage(conversationId, messageId, next)
        : await unreactToMessage(conversationId, messageId);
      if (!result.ok) {
        setError(result.error ?? t('messages.reactionFailed'));
      }
    });
  };

  const current = REACTIONS.find((reaction) => reaction.key === state.own);

  return (
    <span className="relative inline-flex items-center gap-4">
      {state.count > 0 ? (
        <span className="text-2xs text-text-subtle">
          <span aria-hidden="true">· </span>
          {current ? (
            <span aria-hidden="true" className="me-2">
              {current.glyph}
            </span>
          ) : null}
          {t('post.reactionCount', { count: state.count })}
          {current ? (
            <span className="sr-only">
              {t('messages.reactionIncludingYours', { reaction: t(current.label) })}
            </span>
          ) : null}
        </span>
      ) : null}
      <button
        type="button"
        onClick={() => setOpen((previous) => !previous)}
        aria-expanded={open}
        aria-label={t('messages.reactToMessage')}
        className="nx-focusable rounded-sm px-4 text-2xs text-text-subtle opacity-0 transition-opacity duration-fast hover:text-text focus-visible:opacity-100 group-hover:opacity-100"
      >
        <span aria-hidden="true">☺</span>
      </button>
      {open ? (
        <span
          role="group"
          aria-label={t('post.reactionsDialog')}
          className={`absolute bottom-full z-10 mb-4 flex gap-2 rounded-full border border-border bg-surface-raised p-4 shadow-md ${isOwnMessage ? 'right-0' : 'left-0'}`}
        >
          {REACTIONS.map((reaction) => (
            <button
              key={reaction.key}
              type="button"
              aria-label={t(reaction.label)}
              aria-pressed={state.own === reaction.key}
              onClick={() => choose(reaction.key)}
              className={`nx-focusable rounded-full px-4 text-base hover:bg-surface-hover ${state.own === reaction.key ? 'bg-accent-subtle' : ''}`}
            >
              <span aria-hidden="true">{reaction.glyph}</span>
            </button>
          ))}
        </span>
      ) : null}
      {error ? (
        <span role="alert" className="text-2xs text-danger">
          {error}
        </span>
      ) : null}
    </span>
  );
}
