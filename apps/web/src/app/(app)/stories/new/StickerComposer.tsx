'use client';

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { useT } from '@/i18n/client';
import { suggestUsers, type UserSuggestion } from '../../../_ui/suggest-actions';
import { SuggestionList, optionId } from '../../../_ui/SuggestionList';
import {
  MAX_STICKERS,
  POLL_OPTION_MAX,
  POLL_OPTIONS_MAX,
  POLL_OPTIONS_MIN,
  POLL_KEY,
  POLL_QUESTION_MAX,
  buildStickers,
  mentionKey,
  placeStickers,
  pollIsValid,
  type MentionDraft,
  type PollDraft,
  type StickerPayloadDraft,
  type StickerPosition,
} from '@/lib/story-stickers';
import { StickerPositioner } from './StickerPositioner';

/**
 * The two stickers a story can carry from the web create forms: @mentions and one poll.
 *
 * A mention is chosen from `GET /search/users/suggest` (debounced, stale replies dropped) and sends only the
 * account id. A poll takes a question and 2–4 answers. Each sticker starts at an automatic spot and can then be
 * dragged, or nudged from the keyboard, in the preview ({@link StickerPositioner}); positions are clamped to the
 * safe area and sent as `positionX`/`positionY` in [0, 1]. The rules and the geometry are in
 * `lib/story-stickers.ts`; the server re-validates both.
 *
 * `onChange` receives the drafts and whether they are sendable. An unfinished poll makes the set invalid rather
 * than being silently dropped, so the owning form can disable "Share" and say why.
 */

const DEBOUNCE_MS = 200;
const MIN_QUERY = 2;

export function StickerComposer({
  onChange,
  backdrop,
}: {
  onChange: (stickers: StickerPayloadDraft[], valid: boolean) => void;
  /** What the positioning preview shows behind the stickers. */
  backdrop?: { color?: string; text?: string };
}) {
  const t = useT();
  const baseId = useId();
  const listId = `${baseId}-mentions`;
  const [mentions, setMentions] = useState<MentionDraft[]>([]);
  const [poll, setPoll] = useState<PollDraft | null>(null);
  /** Positions the author chose, by sticker key; a sticker without one sits at its automatic spot. */
  const [positions, setPositions] = useState<Record<string, StickerPosition>>({});
  const [query, setQuery] = useState('');
  const [suggestions, setSuggestions] = useState<UserSuggestion[]>([]);
  const [active, setActive] = useState(0);
  const [searched, setSearched] = useState(false);
  const sequence = useRef(0);

  const stickerCount = mentions.length + (poll ? 1 : 0);
  const atLimit = stickerCount >= MAX_STICKERS;

  useEffect(() => {
    const valid = poll === null || pollIsValid(poll);
    onChange(buildStickers(mentions, poll, positions), valid);
  }, [mentions, poll, positions, onChange]);

  const placed = useMemo(
    () => placeStickers(mentions, poll, positions),
    [mentions, poll, positions],
  );
  const move = useCallback((key: string, position: StickerPosition) => {
    setPositions((current) => ({ ...current, [key]: position }));
  }, []);
  /** Forgets a removed sticker's position, so adding it again starts at its automatic spot. */
  const forget = (key: string) =>
    setPositions((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });

  // Debounced people search; stale replies are dropped by sequence number.
  useEffect(() => {
    const q = query.trim().replace(/^@/, '');
    if (Array.from(q).length < MIN_QUERY) {
      setSuggestions([]);
      setSearched(false);
      return;
    }
    const current = ++sequence.current;
    const timer = setTimeout(async () => {
      const found = await suggestUsers(q, 6);
      if (current !== sequence.current) return;
      setSuggestions(
        found.filter((person) => !mentions.some((mention) => mention.userId === person.id)),
      );
      setActive(0);
      setSearched(true);
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, mentions]);

  const choose = (person: UserSuggestion) => {
    if (atLimit || mentions.some((mention) => mention.userId === person.id)) return;
    setMentions((current) => [
      ...current,
      { userId: person.id, handle: person.handle, name: person.name },
    ]);
    setQuery('');
    setSuggestions([]);
    setSearched(false);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (suggestions.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((index) => (index + 1) % suggestions.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((index) => (index - 1 + suggestions.length) % suggestions.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const person = suggestions[active];
      if (person) choose(person);
    } else if (event.key === 'Escape') {
      setSuggestions([]);
    }
  };

  const setOption = (index: number, value: string) =>
    setPoll((current) =>
      current
        ? {
            ...current,
            options: current.options.map((option, i) => (i === index ? value : option)),
          }
        : current,
    );

  const pollInvalid = poll !== null && !pollIsValid(poll);
  const listOpen = suggestions.length > 0;

  return (
    <fieldset className="space-y-12 rounded-lg border border-border p-12">
      <legend className="nx-label px-4">{t('stories.stickers.title')}</legend>
      <p className="text-xs text-text-muted">{t('stories.stickers.hint')}</p>

      {/* Mentions */}
      <div className="relative">
        <label htmlFor={`${baseId}-mention`} className="nx-label">
          {t('stories.stickers.mention')}
        </label>
        <input
          id={`${baseId}-mention`}
          type="text"
          role="combobox"
          aria-expanded={listOpen}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={listOpen ? optionId(listId, active) : undefined}
          className="nx-input"
          placeholder={t('stories.stickers.mentionPlaceholder')}
          value={query}
          maxLength={51}
          disabled={atLimit}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
          onBlur={() => setSuggestions([])}
        />
        {listOpen ? (
          <SuggestionList
            id={listId}
            suggestions={suggestions}
            active={active}
            onChoose={(suggestion) => {
              if (suggestion.kind === 'user') choose(suggestion);
            }}
            onHover={setActive}
            label={t('stories.stickers.mentionSuggestions')}
            className="absolute inset-x-0 top-full mt-4"
          />
        ) : searched && query.trim() ? (
          <p className="mt-4 text-xs text-text-muted" aria-live="polite">
            {t('stories.stickers.mentionNone')}
          </p>
        ) : null}
        {atLimit ? (
          <p className="mt-4 text-xs text-text-muted">
            {t('stories.stickers.limit', { max: MAX_STICKERS })}
          </p>
        ) : null}
      </div>

      {mentions.length > 0 ? (
        <ul className="flex flex-wrap gap-8" aria-label={t('stories.stickers.mentioned')}>
          {mentions.map((mention) => (
            <li
              key={mention.userId}
              className="flex items-center gap-4 rounded-full bg-accent-subtle ps-12 text-sm text-text"
            >
              <span dir="ltr">@{mention.handle}</span>
              <button
                type="button"
                className="nx-focusable flex min-h-tap min-w-tap items-center justify-center rounded-full"
                aria-label={t('stories.stickers.remove', { label: `@${mention.handle}` })}
                onClick={() => {
                  setMentions((current) =>
                    current.filter((entry) => entry.userId !== mention.userId),
                  );
                  forget(mentionKey(mention.userId));
                }}
              >
                <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {/* Poll */}
      {poll === null ? (
        <button
          type="button"
          className="nx-btn-secondary"
          disabled={atLimit}
          onClick={() => setPoll({ question: '', options: ['', ''] })}
        >
          {t('stories.stickers.addPoll')}
        </button>
      ) : (
        <div className="space-y-8 rounded-md bg-surface-sunken p-12">
          <div>
            <label htmlFor={`${baseId}-question`} className="nx-label">
              {t('stories.stickers.pollQuestion')}
            </label>
            <input
              id={`${baseId}-question`}
              className="nx-input"
              maxLength={POLL_QUESTION_MAX}
              value={poll.question}
              onChange={(event) => setPoll({ ...poll, question: event.target.value })}
            />
          </div>
          {poll.options.map((option, index) => (
            <div key={index} className="flex items-end gap-8">
              <div className="min-w-0 flex-1">
                <label htmlFor={`${baseId}-option-${index}`} className="nx-label">
                  {t('stories.stickers.pollOption', { number: index + 1 })}
                </label>
                <input
                  id={`${baseId}-option-${index}`}
                  className="nx-input"
                  maxLength={POLL_OPTION_MAX}
                  value={option}
                  onChange={(event) => setOption(index, event.target.value)}
                />
              </div>
              {poll.options.length > POLL_OPTIONS_MIN ? (
                <button
                  type="button"
                  className="nx-btn-ghost min-h-tap"
                  aria-label={t('stories.stickers.removeOption', { number: index + 1 })}
                  onClick={() =>
                    setPoll({ ...poll, options: poll.options.filter((_, i) => i !== index) })
                  }
                >
                  <span aria-hidden="true">×</span>
                </button>
              ) : null}
            </div>
          ))}
          <div className="flex flex-wrap gap-8">
            {poll.options.length < POLL_OPTIONS_MAX ? (
              <button
                type="button"
                className="nx-btn-secondary"
                onClick={() => setPoll({ ...poll, options: [...poll.options, ''] })}
              >
                {t('stories.stickers.addOption')}
              </button>
            ) : null}
            <button
              type="button"
              className="nx-btn-ghost"
              onClick={() => {
                setPoll(null);
                forget(POLL_KEY);
              }}
            >
              {t('stories.stickers.removePoll')}
            </button>
          </div>
          {pollInvalid ? (
            <p className="text-xs text-text-muted" aria-live="polite">
              {t('stories.stickers.pollIncomplete', {
                min: POLL_OPTIONS_MIN,
                max: POLL_OPTIONS_MAX,
              })}
            </p>
          ) : null}
        </div>
      )}

      <StickerPositioner stickers={placed} onMove={move} backdrop={backdrop} />
    </fieldset>
  );
}
