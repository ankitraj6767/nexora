'use client';

import Link from 'next/link';
import { useLayoutEffect, useRef, useState, useTransition, type ReactNode } from 'react';
import { useLocale } from '@/i18n/client';
import type { StoryPollResults, StoryStickerView } from '@/lib/types';
import { voteStoryPoll } from '../../stories-actions';
import { readStoryPoll, validStoryPollOptions } from '@/lib/story-poll-receipt';
import { useReactionViewer } from '../../../_post/reactions';

/**
 * A story poll: answer buttons while the viewer may vote, then the tally the server disclosed.
 *
 * The server decides who sees counts (the author, and people who voted) — this renders `counts` when present and
 * never computes or hides one itself. A closed poll (the story expired, seen through a highlight) with no tally
 * for this viewer lists the answers and says it is closed, rather than offering buttons that would fail.
 */
function PollSticker({
  storyId,
  authorId,
  sticker,
}: {
  storyId: string;
  authorId: string;
  sticker: StoryStickerView;
}) {
  const viewerId = useReactionViewer();
  return (
    <PollStickerScope
      key={`${viewerId ?? 'unavailable'}:${storyId}:${sticker.id}`}
      viewerId={viewerId}
      storyId={storyId}
      authorId={authorId}
      sticker={sticker}
    />
  );
}

function PollStickerScope({
  storyId,
  authorId,
  sticker,
  viewerId,
}: {
  storyId: string;
  authorId: string;
  sticker: StoryStickerView;
  viewerId?: string;
}) {
  const { t } = useLocale();
  const expectedOptions = validStoryPollOptions(sticker.payload.options)
    ? sticker.payload.options
    : [];
  const incoming = viewerId
    ? readStoryPoll(sticker.poll, expectedOptions, viewerId === authorId)
    : null;
  const fingerprint = JSON.stringify(incoming);
  const [projection, setProjection] = useState<{ source: string; poll: StoryPollResults | null }>({
    source: fingerprint,
    poll: incoming,
  });
  if (projection.source !== fingerprint) {
    // Story votes are one-way. An old pre-vote snapshot must not erase a confirmed vote;
    // a genuinely unreadable projection, however, must not keep showing a private tally.
    const staleBeforeVote = projection.poll?.viewerVote != null && incoming?.canVote === true;
    setProjection({ source: fingerprint, poll: staleBeforeVote ? projection.poll : incoming });
  }
  const poll = projection.poll;
  const [error, setError] = useState<string | null>(null);
  const [unknown, setUnknown] = useState(false);
  const [closed, setClosed] = useState(false);
  const [pending, startTransition] = useTransition();
  const lock = useRef(false);
  const generation = useRef(0);
  useLayoutEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );
  const question = sticker.payload.question ?? '';
  const options = poll?.options ?? expectedOptions;

  const vote = (index: number) => {
    if (lock.current || pending || !viewerId || !poll?.canVote || closed || unknown) return;
    lock.current = true;
    const visit = generation.current;
    setError(null);
    startTransition(async () => {
      try {
        const result = await voteStoryPoll(storyId, sticker.id, index, viewerId, expectedOptions);
        if (generation.current !== visit) return;
        if (result.ok && result.poll) {
          setProjection({ source: fingerprint, poll: result.poll });
          return;
        }
        if (result.code === 'STORY_EXPIRED' || result.code === 'POLL_CLOSED') {
          setClosed(true);
          return;
        }
        if (
          result.code === 'POLL_ALREADY_VOTED' ||
          result.code === 'STORY_POLL_UNCONFIRMED' ||
          result.ok
        ) {
          setUnknown(true);
          setError(
            result.code === 'POLL_ALREADY_VOTED'
              ? t('stories.poll.alreadyVoted')
              : t('stories.poll.voteUnconfirmed'),
          );
          return;
        }
        lock.current = false;
        setError(result.error ?? t('stories.poll.voteFailed'));
      } catch {
        if (generation.current !== visit) return;
        setUnknown(true);
        setError(t('stories.poll.voteUnconfirmed'));
      }
    });
  };

  const counts = poll?.counts ?? null;
  const total = poll?.totalVotes ?? null;
  return (
    <div
      role="group"
      aria-label={t('stories.poll.label', { question })}
      className="w-[240px] max-w-full space-y-6 rounded-lg bg-surface/95 p-12 text-start shadow-md"
    >
      <p className="text-sm font-semibold text-text">{question}</p>
      {poll?.canVote && !closed ? (
        <ul className="space-y-4">
          {options.map((option, index) => (
            <li key={`${sticker.id}-${index}`}>
              <button
                type="button"
                disabled={pending || unknown}
                onClick={() => vote(index)}
                className="nx-btn-secondary w-full justify-start text-sm"
              >
                {option}
              </button>
            </li>
          ))}
        </ul>
      ) : counts && total !== null ? (
        <ul className="space-y-4" aria-label={t('stories.poll.results')}>
          {options.map((option, index) => {
            // The validated projection proves every answer has exactly one count.
            const count = counts[index];
            if (count === undefined) return null;
            const percent = total > 0 ? Math.round((count / total) * 100) : 0;
            const mine = poll?.viewerVote === index;
            return (
              <li
                key={`${sticker.id}-${index}`}
                className="relative overflow-hidden rounded-md border border-border"
              >
                <span
                  aria-hidden="true"
                  className={`absolute inset-y-0 start-0 ${mine ? 'bg-accent-subtle' : 'bg-surface-hover'}`}
                  style={{ width: `${percent}%` }}
                />
                <span className="relative flex items-center justify-between gap-8 px-8 py-4 text-xs text-text">
                  <span className="truncate">
                    {option}
                    {mine ? <span className="sr-only"> {t('stories.poll.yourVote')}</span> : null}
                    {mine ? <span aria-hidden="true"> ✓</span> : null}
                  </span>
                  <span>{t('stories.poll.percent', { percent })}</span>
                </span>
              </li>
            );
          })}
          <li className="text-2xs text-text-muted">{t('stories.poll.votes', { count: total })}</li>
        </ul>
      ) : (
        <>
          <ul className="space-y-2 text-xs text-text-muted">
            {options.map((option, index) => (
              <li key={`${sticker.id}-${index}`}>{option}</li>
            ))}
          </ul>
          <p className="text-2xs text-text-muted">
            {poll || closed ? t('stories.poll.closed') : t('stories.poll.resultsUnavailable')}
          </p>
        </>
      )}
      {error ? (
        <p role="alert" className="text-2xs text-danger">
          {error}{' '}
          {unknown ? (
            <a
              href={`/stories/${encodeURIComponent(authorId)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="nx-focusable underline"
            >
              {t('stories.checkSharedStory')}
            </a>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The overlays on one frame, placed at their normalised positions so a sticker lands in the same place at any
 * frame size. Above the tap zones so a mention or a poll answer is pressable.
 */
export function StoryStickers({
  storyId,
  authorId,
  stickers,
}: {
  storyId: string;
  authorId: string;
  stickers: StoryStickerView[] | undefined;
}) {
  const { t } = useLocale();
  if (!stickers || stickers.length === 0) {
    return null;
  }
  return (
    <>
      {stickers.map((sticker) => {
        // Physical `left`, not a logical inset: the position is a point on the picture, which does not mirror
        // in a right-to-left layout.
        const style = {
          left: `${sticker.positionX * 100}%`,
          top: `${sticker.positionY * 100}%`,
        };
        let content: ReactNode = null;
        if (sticker.kind === 'POLL') {
          content = <PollSticker storyId={storyId} authorId={authorId} sticker={sticker} />;
        } else if (sticker.kind === 'MENTION' && sticker.payload.handle) {
          content = (
            <Link
              href={`/u/${encodeURIComponent(sticker.payload.handle)}`}
              className="nx-focusable rounded-md bg-surface/95 px-8 py-4 text-sm font-semibold text-text shadow-sm hover:underline"
              aria-label={t('stories.mentionLabel', { handle: sticker.payload.handle })}
            >
              @{sticker.payload.handle}
            </Link>
          );
        } else {
          const label =
            typeof sticker.payload.name === 'string'
              ? sticker.payload.name
              : typeof sticker.payload.tag === 'string'
                ? `#${sticker.payload.tag}`
                : null;
          content = label ? (
            <span className="rounded-md bg-surface/95 px-8 py-4 text-sm font-semibold text-text shadow-sm">
              {label}
            </span>
          ) : null;
        }
        if (!content) return null;
        return (
          <div
            key={sticker.id}
            className="absolute z-30 -translate-x-1/2 -translate-y-1/2"
            style={style}
          >
            {content}
          </div>
        );
      })}
    </>
  );
}
