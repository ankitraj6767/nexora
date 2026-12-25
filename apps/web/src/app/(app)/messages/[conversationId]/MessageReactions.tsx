'use client';

import { useLayoutEffect, useRef, useState, useTransition } from 'react';
import { useLocale } from '@/i18n/client';
import { reactionGlyph, reactionLabel, useReactionTypes } from '../../../_post/reactions';
import { reactToMessage, unreactToMessage } from '../messaging-actions';

import { resolveReactionProjection, type ReactionSnapshot } from './message-reaction-projection';

/** Confirmed reaction projection, with explicit handoff to a fresh authorized server read.
 * The configured server vocabulary is shared with posts and stories. No optimistic double taps. */
export function MessageReactions({
  viewerId,
  conversationId,
  messageId,
  count,
  own,
  isOwnMessage,
}: {
  viewerId: string;
  conversationId: string;
  messageId: string;
  count: number;
  own?: string;
  isOwnMessage: boolean;
}) {
  const { t } = useLocale();
  const types = useReactionTypes();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [pending, startTransition] = useTransition();
  const locked = useRef(false);
  const [snapshot, setSnapshot] = useState<ReactionSnapshot | null>(null);
  const source = { count, own: own ?? null };
  const sourceRef = useRef(source);
  useLayoutEffect(() => {
    sourceRef.current = { count, own: own ?? null };
  }, [count, own]);

  const resolved = resolveReactionProjection(source, snapshot);
  if (resolved.retire) setSnapshot(null);
  const state = resolved.shown;
  function choose(key: string) {
    if (locked.current || unconfirmed || !types.includes(key)) return;
    locked.current = true;
    setError(null);
    setOpen(false);
    const next = state.own === key ? null : key;
    const before = source;
    startTransition(async () => {
      try {
        const result =
          next === null
            ? await unreactToMessage(conversationId, messageId, viewerId)
            : await reactToMessage(conversationId, messageId, next, viewerId);
        if (result.ok && typeof result.count === 'number' && result.own === next) {
          setSnapshot({
            previous: [sourceRef.current, before, state],
            receipt: { count: result.count, own: next },
          });
          locked.current = false;
        } else if (
          result.code === 'MESSAGE_WRITE_UNCONFIRMED' ||
          result.code?.startsWith('DRAFT_SCOPE_') ||
          result.ok
        ) {
          setUnconfirmed(true);
        } else {
          setError(result.error ?? t('messages.reactionFailed'));
          locked.current = false;
        }
      } catch {
        setUnconfirmed(true);
      }
    });
  }

  return (
    <span className="relative inline-flex items-center gap-4">
      {state.count > 0 ? (
        <span className="text-2xs text-text-subtle">
          <span aria-hidden="true">· </span>
          {state.own ? (
            <span aria-hidden="true" className="me-2">
              {reactionGlyph(t, state.own)}
            </span>
          ) : null}
          {t('post.reactionCount', { count: state.count })}
          {state.own ? (
            <span className="sr-only">
              {t('messages.reactionIncludingYours', { reaction: reactionLabel(t, state.own) })}
            </span>
          ) : null}
        </span>
      ) : null}
      <button
        type="button"
        onClick={() => setOpen((previous) => !previous)}
        aria-expanded={open}
        aria-label={t('messages.reactToMessage')}
        disabled={pending || unconfirmed}
        className="nx-focusable rounded-sm px-4 text-2xs text-text-subtle opacity-100 transition-opacity duration-fast hover:text-text focus-visible:opacity-100 group-hover:opacity-100 sm:opacity-0"
      >
        <span aria-hidden="true">☺</span>
      </button>
      {open ? (
        <span
          role="group"
          aria-label={t('post.reactionsDialog')}
          className={`absolute bottom-full z-10 mb-4 flex w-max max-w-[min(18rem,calc(100vw-2rem))] flex-wrap gap-2 rounded-lg border border-border bg-surface-raised p-4 shadow-md ${isOwnMessage ? 'right-0' : 'left-0'}`}
        >
          {types.map((key) => (
            <button
              key={key}
              type="button"
              aria-label={reactionLabel(t, key)}
              aria-pressed={state.own === key}
              disabled={pending || unconfirmed}
              onClick={() => choose(key)}
              className={`nx-focusable min-h-tap rounded-full px-4 text-base hover:bg-surface-hover ${state.own === key ? 'bg-accent-subtle' : ''}`}
            >
              <span aria-hidden="true">{reactionGlyph(t, key)}</span>
            </button>
          ))}
        </span>
      ) : null}
      {unconfirmed ? (
        <span role="alert" className="text-2xs text-danger">
          {t('messages.messageWriteUnconfirmed')}{' '}
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="nx-focusable underline"
          >
            {t('messages.reviewConversation')}
          </button>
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
