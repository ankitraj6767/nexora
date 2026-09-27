'use client';

import { useActionState, useEffect, useId, useRef, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { createPost, type ActionResult } from './actions';
import { AttachmentTray } from './AttachmentTray';
import { useAttachments } from './useAttachments';
import { ACCEPTED_IMAGE_TYPES, ACCEPTED_VIDEO_TYPES } from '@/lib/upload-client';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { PollEditor } from './composer/PollEditor';
import { CustomAudiencePicker } from './composer/CustomAudiencePicker';
import { useTokenAutocomplete } from './composer/useTokenAutocomplete';
import { SuggestionList, optionId } from '../_ui/SuggestionList';

/**
 * The post composer: text with @mention and #hashtag suggestions, up to ten photos with descriptions (or one
 * video, or a poll), and an audience — including a hand-picked one.
 *
 * Photos upload directly to object storage the moment they are chosen (brief §11 — never through this
 * server), with progress, cancel and retry. Posting waits for uploads to finish rather than racing them: a
 * post published with a half-uploaded photo would silently drop it.
 *
 * The draft text is kept in `sessionStorage`, so a reload or an accidental navigation does not lose what
 * somebody wrote. Session rather than local storage deliberately: it goes when the browser does, which is
 * the right lifetime for unpublished words on what may be a shared computer.
 *
 * <h2>Polls and photos are exclusive</h2>
 * The server refuses a post with both (`POLL_WITH_MEDIA`), so the composer makes the choice visible up front:
 * "Add a poll" is disabled while photos are attached and "Add photos" while a poll is open, each with the
 * reason in its description rather than a refusal after pressing Post.
 *
 * <h2>Not here yet</h2>
 * Location and feeling — the API is gaining them now and they will land with it rather than ahead of it.
 */
const MAX_CHARS = 5000;
/** Mirrors `nexora.limits.media-per-post-max`. */
const MAX_PHOTOS = 10;
/** Show the counter only when it starts to matter, so it is not permanent clutter. */
const COUNTER_THRESHOLD = 0.8;
const DRAFT_KEY = 'nx_composer_draft';

const AUDIENCES = ['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS', 'PRIVATE', 'CUSTOM'] as const;

function PostButton({ disabled, waiting }: { disabled: boolean; waiting: boolean }) {
  const t = useT();
  const { pending } = useFormStatus();
  return (
    <button type="submit" className="nx-btn-primary px-20" disabled={pending || disabled}>
      <span aria-live="polite">
        {pending ? t('composer.posting') : waiting ? t('composer.uploading') : t('composer.post')}
      </span>
    </button>
  );
}

export function Composer({
  allowVideo = false,
  pollOptionsMax = 4,
}: {
  allowVideo?: boolean;
  /** `MetaConfig.pollOptionsMax` — the server's configured ceiling. */
  pollOptionsMax?: number;
}) {
  const t = useT();
  const [state, formAction] = useActionState<ActionResult, FormData>(createPost, { ok: true });
  const [text, setText] = useState('');
  const [pickerErrors, setPickerErrors] = useState<string[]>([]);
  const [audience, setAudience] = useState<string>('FOLLOWERS');
  const [custom, setCustom] = useState<{ userId: string; name: string }[]>([]);
  const [customOpen, setCustomOpen] = useState(false);
  const [pollOpen, setPollOpen] = useState(false);
  const [pollKey, setPollKey] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const attachments = useAttachments(MAX_PHOTOS, { allowVideo });
  const { clear } = attachments;
  const firstRender = useRef(true);
  const listId = useId();
  const autocomplete = useTokenAutocomplete(textRef, text, setText);

  // Restore a draft once, after mount (sessionStorage does not exist during the server render).
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(DRAFT_KEY);
      if (saved) {
        setText(saved);
      }
    } catch {
      // Storage disabled. The composer still works; it just cannot remember.
    }
  }, []);

  useEffect(() => {
    try {
      if (text === '') {
        sessionStorage.removeItem(DRAFT_KEY);
      } else {
        sessionStorage.setItem(DRAFT_KEY, text);
      }
    } catch {
      // As above.
    }
  }, [text]);

  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    // `ok` alone: a post that published with a warning (a description not saved) has still published, and
    // keeping the composer full would invite posting it twice.
    if (state.ok) {
      setText('');
      setPickerErrors([]);
      clear();
      setPollOpen(false);
      setPollKey((key) => key + 1);
      formRef.current?.reset();
      setAudience('FOLLOWERS');
      setCustom([]);
    }
  }, [state, clear]);

  const remaining = MAX_CHARS - Array.from(text).length;
  const over = remaining < 0;
  const showCounter = Array.from(text).length >= MAX_CHARS * COUNTER_THRESHOLD;
  const hasMedia = attachments.items.length > 0;
  const hasContent = text.trim() !== '' || attachments.ready.length > 0 || pollOpen;

  return (
    <form ref={formRef} action={formAction} className="nx-card p-16">
      <label htmlFor="composer-body" className="sr-only">
        {t('composer.label')}
      </label>
      <div className="relative">
        {/*
          Mentions and hashtags suggest as you type. The textarea keeps focus and points
          `aria-activedescendant` at the highlighted suggestion; `aria-autocomplete="list"` and the live count
          below tell a screen reader that suggestions exist and how to reach them. (A multi-line field cannot
          carry `role="combobox"`, which ARIA defines for single-line inputs — the search box uses the full
          combobox role.)
        */}
        <textarea
          ref={textRef}
          id="composer-body"
          name="body"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            autocomplete.onInput(event.target);
          }}
          onKeyDown={autocomplete.onKeyDown}
          onClick={(event) => autocomplete.onInput(event.currentTarget)}
          onBlur={autocomplete.close}
          placeholder={t('composer.placeholder')}
          rows={3}
          className="nx-input resize-y border-0 bg-transparent px-0 focus-visible:shadow-none"
          aria-describedby="composer-help composer-suggest-status"
          aria-autocomplete="list"
          aria-controls={autocomplete.open ? listId : undefined}
          aria-activedescendant={
            autocomplete.open ? optionId(listId, autocomplete.active) : undefined
          }
        />
        {autocomplete.open ? (
          <SuggestionList
            id={listId}
            label={t('composer.suggestions')}
            suggestions={autocomplete.suggestions}
            active={autocomplete.active}
            onChoose={autocomplete.choose}
            onHover={autocomplete.setActive}
            className="absolute inset-x-0 top-full mt-4"
          />
        ) : null}
        <p id="composer-suggest-status" className="sr-only" aria-live="polite">
          {autocomplete.open
            ? t('composer.suggestionsAvailable', { count: autocomplete.suggestions.length })
            : ''}
        </p>
      </div>

      {pollOpen ? (
        <PollEditor key={pollKey} maxOptions={pollOptionsMax} onRemove={() => setPollOpen(false)} />
      ) : null}

      <AttachmentTray
        items={attachments.items}
        onRemove={attachments.remove}
        onRetry={attachments.retry}
        onMove={attachments.move}
        onAlt={attachments.setAlt}
      />

      {/* Order is the order of these inputs, which is the tray's order. */}
      {attachments.ready.map((item) => (
        <span key={item.localId}>
          <input type="hidden" name="mediaAssetIds" value={item.assetId} />
          <input type="hidden" name={`alt:${item.assetId}`} value={item.alt} />
        </span>
      ))}

      {audience === 'CUSTOM'
        ? custom.map((person) => (
            <input
              key={person.userId}
              type="hidden"
              name="customAudienceUserIds"
              value={person.userId}
            />
          ))
        : null}

      {pickerErrors.length > 0 ? (
        <ul role="alert" className="mt-8 space-y-2 text-sm text-danger">
          {pickerErrors.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      ) : null}

      {state.error ? (
        <p role="alert" className="mt-8 text-sm text-danger">
          {state.error}
        </p>
      ) : null}

      <div className="mt-12 flex flex-wrap items-center justify-between gap-8 border-t border-border pt-12">
        <div className="flex flex-wrap items-center gap-8">
          <input
            ref={fileRef}
            id="composer-photos"
            type="file"
            accept={[...ACCEPTED_IMAGE_TYPES, ...(allowVideo ? ACCEPTED_VIDEO_TYPES : [])].join(
              ',',
            )}
            multiple
            className="sr-only"
            onChange={(event) => {
              if (event.target.files) {
                setPickerErrors(attachments.add(event.target.files));
              }
              // Cleared so choosing the same file again after removing it still fires a change.
              event.target.value = '';
            }}
          />
          <button
            type="button"
            className="nx-btn-ghost px-8 py-4 text-sm"
            onClick={() => fileRef.current?.click()}
            disabled={
              pollOpen ||
              attachments.items.length >= MAX_PHOTOS ||
              attachments.items.some((item) => item.video)
            }
            aria-describedby={pollOpen ? 'composer-exclusive' : undefined}
          >
            {allowVideo ? t('composer.addPhotosOrVideo') : t('composer.addPhotos')}
          </button>
          <button
            type="button"
            className="nx-btn-ghost px-8 py-4 text-sm"
            onClick={() => setPollOpen(true)}
            disabled={pollOpen || hasMedia}
            aria-describedby={hasMedia ? 'composer-exclusive' : undefined}
          >
            {t('composer.addPoll')}
          </button>
          <label htmlFor="composer-audience" className="text-xs text-text-muted">
            {t('composer.audience')}
          </label>
          <select
            id="composer-audience"
            name="audience"
            value={audience}
            onChange={(event) => {
              setAudience(event.target.value);
              if (event.target.value === 'CUSTOM') {
                setCustomOpen(true);
              }
            }}
            className="nx-input w-auto py-4 text-sm"
          >
            {AUDIENCES.map((value) => (
              <option key={value} value={value}>
                {t(`composer.audiences.${value}` as MessageKey)}
              </option>
            ))}
          </select>
          {audience === 'CUSTOM' ? (
            <button
              type="button"
              className="nx-btn-ghost px-8 py-4 text-xs"
              onClick={() => setCustomOpen(true)}
            >
              {custom.length > 0
                ? t('composer.customCount', { count: custom.length })
                : t('composer.customEdit')}
            </button>
          ) : null}
        </div>

        <div className="flex items-center gap-12">
          {showCounter ? (
            <span
              // polite, not assertive: a counter that interrupts on every keystroke is unusable
              // with a screen reader.
              aria-live="polite"
              className={`text-xs ${over ? 'text-danger' : 'text-text-muted'}`}
            >
              {remaining}
            </span>
          ) : null}
          <PostButton
            disabled={!hasContent || over || attachments.busy || attachments.failed}
            waiting={attachments.busy}
          />
        </div>
      </div>

      <p id="composer-help" className="sr-only">
        {t('composer.help', {
          max: MAX_CHARS,
          photos: MAX_PHOTOS,
          video: allowVideo ? t('composer.helpVideo') : '',
        })}
      </p>
      <p id="composer-exclusive" className="sr-only">
        {t('composer.pollNoMedia')}
      </p>

      {attachments.failed ? (
        <p className="mt-8 text-xs text-text-muted">{t('composer.retryFailed')}</p>
      ) : null}

      <CustomAudiencePicker
        open={customOpen}
        onClose={() => setCustomOpen(false)}
        selected={custom}
        onChange={setCustom}
      />
    </form>
  );
}
