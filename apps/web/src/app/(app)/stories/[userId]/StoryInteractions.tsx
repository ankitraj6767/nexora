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
import {
  reactionGlyph,
  reactionLabel,
  useReactionTypes,
  useReactionViewer,
} from '../../../_post/reactions';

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
  const viewerId = useReactionViewer();
  if (!viewerId || viewerId === story.authorId) return null;
  return (
    <StoryInteractionScope
      key={`${viewerId}:${story.id}`}
      viewerId={viewerId}
      story={story}
      onFocusChange={onFocusChange}
    />
  );
}

function StoryInteractionScope({
  story,
  viewerId,
  onFocusChange,
}: {
  story: StoryView;
  viewerId: string;
  onFocusChange?: (focused: boolean) => void;
}) {
  const { t } = useLocale();
  const types = useReactionTypes();
  const replyId = useId();
  const [reaction, setReaction] = useState<string | null>(story.viewerReaction ?? null);
  const [reply, setReply] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [reactionError, setReactionError] = useState<string | null>(null);
  const [replyError, setReplyError] = useState<string | null>(null);
  const [reactionUnknown, setReactionUnknown] = useState(false);
  const [replyUnknown, setReplyUnknown] = useState(false);
  const [reacting, startReacting] = useTransition();
  const [sending, startSending] = useTransition();
  const reactionLock = useRef(false);
  const replyLock = useRef(false);
  const frameGeneration = useRef(0);
  const replyRevision = useRef(0);

  // Keyed by exact viewer and story. A previous frame or owner cannot change this draft.
  useLayoutEffect(
    () => () => {
      frameGeneration.current += 1;
    },
    [],
  );

  // A genuinely changed server reaction may replace the shown value, but must never clear a reply.
  useEffect(() => {
    setReaction(story.viewerReaction ?? null);
  }, [story.viewerReaction]);

  const react = (key: string) => {
    if (reactionLock.current || reacting || !types.includes(key)) return;
    reactionLock.current = true;
    const next = reaction === key ? null : key;
    const generation = frameGeneration.current;
    setReactionError(null);
    startReacting(async () => {
      try {
        const result = await setStoryReaction(story.id, next, viewerId);
        if (frameGeneration.current !== generation) return;
        if (result.ok && result.state) {
          setReaction(result.state.ownReaction ?? null);
          reactionLock.current = false;
          return;
        }
        if (result.code === 'STORY_REACTION_UNCONFIRMED' || result.ok) {
          setReactionUnknown(true);
          setReactionError(t('stories.reactionUnconfirmed'));
          return;
        }
        reactionLock.current = false;
        setReactionError(result.error ?? t('stories.reactFailed'));
      } catch {
        if (frameGeneration.current !== generation) return;
        setReactionUnknown(true);
        setReactionError(t('stories.reactionUnconfirmed'));
      }
    });
  };

  const send = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = reply.trim();
    if (!text || replyLock.current || sending) return;
    const clientId = crypto.randomUUID();
    replyLock.current = true;
    const generation = frameGeneration.current;
    const submittedRevision = replyRevision.current;
    setReplyError(null);
    setSentTo(null);
    startSending(async () => {
      try {
        const result = await replyToStory(story.id, text, viewerId, clientId);
        if (frameGeneration.current !== generation) return;
        if (result.ok && result.conversationId && result.messageId) {
          if (replyRevision.current === submittedRevision) setReply('');
          setSentTo(result.conversationId);
          replyLock.current = false;
          return;
        }
        if (result.code === 'STORY_REPLY_UNCONFIRMED' || result.ok) {
          setReplyUnknown(true);
          setReplyError(t('stories.reply.unconfirmed'));
          return;
        }
        replyLock.current = false;
        setReplyError(result.error ?? t('stories.reply.failed'));
      } catch {
        if (frameGeneration.current !== generation) return;
        setReplyUnknown(true);
        setReplyError(t('stories.reply.unconfirmed'));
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
              disabled={reacting || reactionUnknown}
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

      <form onSubmit={send} method="post" className="flex items-center gap-8">
        <label htmlFor={replyId} className="sr-only">
          {t('stories.reply.label', { name: story.authorDisplayName ?? story.authorHandle })}
        </label>
        <input
          id={replyId}
          className="nx-input flex-1"
          value={reply}
          readOnly={replyUnknown}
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
          disabled={sending || replyUnknown || reply.trim().length === 0}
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
        {reactionError ? (
          <p role="alert" className="text-danger">
            {reactionError}{' '}
            {reactionUnknown ? (
              <a
                href={`/stories/${encodeURIComponent(story.authorId)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="nx-focusable underline"
              >
                {t('stories.checkSharedStory')}
              </a>
            ) : null}
          </p>
        ) : null}
        {replyError ? (
          <p role="alert" className="text-danger">
            {replyError}{' '}
            {replyUnknown ? (
              <a
                href="/messages"
                target="_blank"
                rel="noopener noreferrer"
                className="nx-focusable underline"
              >
                {t('stories.reply.reviewChat')}
              </a>
            ) : null}
          </p>
        ) : null}
      </div>
    </div>
  );
}
