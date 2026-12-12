'use client';

import Link from 'next/link';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useTransition,
  type FormEvent,
} from 'react';
import { useLocale } from '@/i18n/client';
import type { StoryView } from '@/lib/types';
import { replyToStory, setStoryReaction } from '../../stories-actions';
import { reactionGlyph, reactionLabel, useReactionTypes } from '../../../_post/reactions';

/**
 * Reacting to and replying to somebody else's live story.
 *
 * Only rendered for a frame that is not the viewer's own and has not expired: the server refuses both on an
 * expired story (a highlight keeps a story watchable, not answerable), so offering them there would be a control
 * that always fails.
 *
 * A reply is a direct message to the author. Whether it arrived in their inbox or in their message requests is
 * not something the sender is told — the confirmation says "sent" either way, with a link to the conversation.
 */
export function StoryInteractions({
  story,
  onFocusChange,
}: {
  story: StoryView;
  onFocusChange?: (focused: boolean) => void;
}) {
  const { t } = useLocale();
  const types = useReactionTypes();
  const replyId = useId();
  const [reaction, setReaction] = useState<string | null>(story.viewerReaction ?? null);
  const [reply, setReply] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reacting, startReacting] = useTransition();
  const [sending, startSending] = useTransition();

  // The viewer reuses this component between frames. Retire each frame visit on navigation or unmount,
  // so an earlier receipt cannot touch the current draft, even after going back to the same story.
  const frameGeneration = useRef(0);
  const replyRevision = useRef(0);
  useLayoutEffect(
    () => () => {
      frameGeneration.current += 1;
    },
    [story.id],
  );

  // A different frame is a different conversation line and a different reaction.
  useEffect(() => {
    setReaction(story.viewerReaction ?? null);
    setReply('');
    setSentTo(null);
    setError(null);
  }, [story.id, story.viewerReaction]);

  const react = (key: string) => {
    const next = reaction === key ? null : key;
    const previous = reaction;
    const generation = frameGeneration.current;
    setReaction(next);
    setError(null);
    startReacting(async () => {
      const result = await setStoryReaction(story.id, next);
      if (frameGeneration.current !== generation) return;
      if (!result.ok) {
        setReaction(previous);
        setError(result.error ?? t('stories.reactFailed'));
      }
    });
  };

  const send = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = reply.trim();
    if (!text) return;
    const generation = frameGeneration.current;
    const submittedRevision = replyRevision.current;
    setError(null);
    setSentTo(null);
    startSending(async () => {
      try {
        const result = await replyToStory(story.id, text);
        if (frameGeneration.current !== generation) return;
        if (!result.ok) {
          setError(result.error ?? t('stories.reply.failed'));
          return;
        }
        if (!result.conversationId) {
          setError(t('stories.reply.unconfirmed'));
          return;
        }
        // The receipt only clears the submitted draft, not a subsequent edit with the same text.
        if (replyRevision.current === submittedRevision) setReply('');
        setSentTo(result.conversationId);
      } catch {
        if (frameGeneration.current === generation) setError(t('stories.reply.unconfirmed'));
      }
    });
  };

  return (
    <div className="space-y-8">
      <div
        role="group"
        aria-label={t('stories.reactLabel')}
        className="flex flex-wrap justify-center gap-4"
      >
        {types.map((key) => {
          const label = reactionLabel(t, key);
          return (
            <button
              key={key}
              type="button"
              onClick={() => react(key)}
              disabled={reacting}
              aria-pressed={reaction === key}
              aria-label={label}
              title={label}
              className={`nx-focusable flex size-40 items-center justify-center rounded-full text-lg transition-colors duration-fast ${
                reaction === key ? 'bg-accent-subtle ring-2 ring-accent' : 'hover:bg-surface-hover'
              }`}
            >
              <span aria-hidden="true">{reactionGlyph(t, key)}</span>
            </button>
          );
        })}
      </div>

      <form onSubmit={send} className="flex items-center gap-8">
        <label htmlFor={replyId} className="sr-only">
          {t('stories.reply.label', { name: story.authorDisplayName ?? story.authorHandle })}
        </label>
        <input
          id={replyId}
          className="nx-input flex-1"
          value={reply}
          maxLength={1000}
          placeholder={t('stories.reply.placeholder')}
          onChange={(event) => {
            replyRevision.current += 1;
            setReply(event.target.value);
          }}
          onFocus={() => onFocusChange?.(true)}
          onBlur={() => onFocusChange?.(false)}
        />
        <button
          type="submit"
          className="nx-btn-primary"
          disabled={sending || reply.trim().length === 0}
        >
          {sending ? t('stories.reply.sending') : t('stories.reply.send')}
        </button>
      </form>

      <div aria-live="polite" className="text-center text-xs">
        {sentTo ? (
          <p className="text-text-muted">
            {t('stories.reply.sent')}{' '}
            <Link
              href={`/messages/${encodeURIComponent(sentTo)}`}
              className="text-accent-text underline"
            >
              {t('stories.reply.viewInChat')}
            </Link>
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-danger">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}
