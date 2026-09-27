'use client';

import { useOptimistic, useState, useTransition } from 'react';
import { reactToMessage, unreactToMessage } from '../messaging-actions';

/** The configured set (`reactions_type`), in its sort order. Labels are what screen readers announce. */
const REACTIONS = [
  { key: 'LIKE', glyph: '👍', label: 'Like' },
  { key: 'LOVE', glyph: '❤️', label: 'Love' },
  { key: 'LAUGH', glyph: '😂', label: 'Laugh' },
  { key: 'WOW', glyph: '😮', label: 'Wow' },
  { key: 'SAD', glyph: '😢', label: 'Sad' },
  { key: 'SUPPORT', glyph: '🤝', label: 'Support' },
] as const;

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
        setError(result.error ?? 'That reaction did not register.');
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
          {state.count} {state.count === 1 ? 'reaction' : 'reactions'}
          {current ? <span className="sr-only">, including yours ({current.label})</span> : null}
        </span>
      ) : null}
      <button
        type="button"
        onClick={() => setOpen((previous) => !previous)}
        aria-expanded={open}
        aria-label="React to message"
        className="nx-focusable rounded-sm px-4 text-2xs text-text-subtle opacity-0 transition-opacity duration-fast hover:text-text focus-visible:opacity-100 group-hover:opacity-100"
      >
        <span aria-hidden="true">☺</span>
      </button>
      {open ? (
        <span
          role="group"
          aria-label="Reactions"
          className={`absolute bottom-full z-10 mb-4 flex gap-2 rounded-full border border-border bg-surface-raised p-4 shadow-md ${isOwnMessage ? 'right-0' : 'left-0'}`}
        >
          {REACTIONS.map((reaction) => (
            <button
              key={reaction.key}
              type="button"
              aria-label={reaction.label}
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
