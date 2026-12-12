'use client';

import { useActionState, useCallback, useEffect, useId, useRef, useState } from 'react';
import { useFormStatus } from 'react-dom';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { FeelingOption } from '@/lib/types';
import { ComposerExtras } from './composer/ComposerExtras';
import { createPost, type ActionResult } from './actions';
import { AttachmentTray } from './AttachmentTray';
import { useAttachments } from './useAttachments';
import { ACCEPTED_IMAGE_TYPES, ACCEPTED_VIDEO_TYPES } from '@/lib/upload-client';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { PollEditor } from './composer/PollEditor';
import { CustomAudiencePicker } from './composer/CustomAudiencePicker';
import { GifPicker } from './composer/GifPicker';
import { useTokenAutocomplete } from './composer/useTokenAutocomplete';
import { SuggestionList, optionId } from '../_ui/SuggestionList';
import { useAnalytics } from '../_analytics/AnalyticsProvider';
import type { AnalyticsEventProperties } from '@/lib/analytics/catalogue';
import { useConnectivity } from '../_connectivity/ConnectivityProvider';
import { startHomeRecheck } from './composer/home-recheck';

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
 * <h2>Location, feeling and scheduling</h2>
 * Optional extras in `composer/ComposerExtras`, each posted with the form. A scheduled post is not in anybody's
 * feed until it publishes, so success says where to find it (`/scheduled`) instead of leaving the author to
 * wonder where it went.
 */
const MAX_CHARS = 5000;
/** Mirrors `nexora.limits.media-per-post-max`. */
const MAX_PHOTOS = 10;
/** Show the counter only when it starts to matter, so it is not permanent clutter. */
const COUNTER_THRESHOLD = 0.8;
const DRAFT_KEY_PREFIX = 'nx_composer_draft:v2:';

// A same-page accessibility anchor does not change which feed owns this attempt.
function composerRoute(href: string): string {
  const fragment = href.indexOf('#');
  return fragment === -1 ? href : href.slice(0, fragment);
}

const AUDIENCES = ['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS', 'PRIVATE', 'CUSTOM'] as const;

function PostButton({
  disabled,
  waiting,
  scheduling,
}: {
  disabled: boolean;
  waiting: boolean;
  scheduling: boolean;
}) {
  const t = useT();
  const { pending } = useFormStatus();
  // Offline: disabled with the reason beside it, rather than a failure after pressing Post. The draft is kept.
  const { online } = useConnectivity();
  const offlineReason = useId();
  return (
    <>
      {online ? null : (
        <span id={offlineReason} className="text-xs text-text-muted">
          {t('connectivity.waiting')}
        </span>
      )}
      <button
        type="submit"
        className="nx-btn-primary px-20"
        disabled={pending || disabled || !online}
        aria-describedby={online ? undefined : offlineReason}
      >
        <span aria-live="polite">
          {pending
            ? t('composer.posting')
            : waiting
              ? t('composer.uploading')
              : scheduling
                ? t('composer.schedulePost')
                : t('composer.post')}
        </span>
      </button>
    </>
  );
}

export function Composer({
  allowVideo = false,
  pollOptionsMax = 4,
  feelings = [],
  canSchedule = true,
  gifSearch = false,
  gifProvider = null,
  homeFirstPage = null,
  draftOwner,
}: {
  allowVideo?: boolean;
  /** `MetaConfig.pollOptionsMax` — the server's configured ceiling. */
  pollOptionsMax?: number;
  /** `GET /meta/feelings`. Empty hides the feeling picker. */
  feelings?: FeelingOption[];
  /** `ProfileView.canSchedulePosts` from `/users/me`. False hides the Schedule option. */
  canSchedule?: boolean;
  /** `MetaConfig.capabilities.gifSearch`. False: the GIF dialog offers file upload only. */
  gifSearch?: boolean;
  /** `MetaConfig.gifProvider`, for the provider's required attribution. */
  gifProvider?: string | null;
  homeFirstPage?: { viewerId: string; ids: string[] } | null;
  /** The already-confirmed viewer from the feed; no owner means the draft only lives in memory. */
  draftOwner?: string;
}) {
  const t = useT();
  const [state, formAction] = useActionState<ActionResult, FormData>(createPost, { ok: true });
  const router = useRouter();
  const { online } = useConnectivity();
  const currentHome = useRef(homeFirstPage);
  const stopHomeRecheck = useRef<(() => void) | null>(null);
  useEffect(() => {
    currentHome.current = homeFirstPage;
    if (!homeFirstPage || !online) stopHomeRecheck.current?.();
  }, [homeFirstPage, online]);
  useEffect(() => () => stopHomeRecheck.current?.(), []);
  const [text, setText] = useState('');
  const [pickerErrors, setPickerErrors] = useState<string[]>([]);
  const [audience, setAudience] = useState<string>('FOLLOWERS');
  const [custom, setCustom] = useState<{ userId: string; name: string }[]>([]);
  const [customOpen, setCustomOpen] = useState(false);
  const [gifOpen, setGifOpen] = useState(false);
  const gifFileRef = useRef<HTMLInputElement>(null);
  const [pollOpen, setPollOpen] = useState(false);
  const [pollKey, setPollKey] = useState(0);
  const [scheduling, setScheduling] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  // GIFs are their own media kind on the server and always accepted as a file; search needs a provider.
  const attachments = useAttachments(MAX_PHOTOS, { allowVideo, allowGif: true });
  const { clear } = attachments;
  const observedResult = useRef(state);
  const listId = useId();
  const { track } = useAnalytics();
  // What was submitted, for `post_created` once the action reports success: the shape of the post, never its text.
  const submitted = useRef<{
    route: string;
    edits: number;
    analytics: AnalyticsEventProperties['post_created'];
  } | null>(null);
  const draftEdits = useRef(0);
  const noteDraftEdit = useCallback(() => {
    draftEdits.current++;
  }, []);
  const editText = (next: string) => {
    if (next !== text) noteDraftEdit();
    setText(next);
  };
  const autocomplete = useTokenAutocomplete(textRef, text, editText);
  const noteNativeDraftEdit = (event: { target: EventTarget | null }) => {
    // These controls change fields in the submission. Focus, selection and navigation keys don't.
    if (
      event.target instanceof Element &&
      event.target.matches(
        '[name="audience"], [name="locationName"], [name="feeling"], [name="pollQuestion"], ' +
          '[name="pollOption"], [name="pollDuration"], [name="pollMultiple"], [data-draft-edit]',
      )
    ) {
      noteDraftEdit();
    }
  };

  // Attachment state is immutable and carries its own real edits, including adding, removing,
  // reordering, alt text, and media selected through dialogs. Don't retain an older File in a receipt.
  useEffect(() => noteDraftEdit(), [attachments.items, noteDraftEdit]);

  const storageKey = draftOwner ? DRAFT_KEY_PREFIX + encodeURIComponent(draftOwner) : null;
  const [restoredKey, setRestoredKey] = useState<string | null>(null);

  // Only a confirmed owner can restore a draft. The feed remounts this form when that scope changes.
  useEffect(() => {
    if (!storageKey) return;
    try {
      const saved = sessionStorage.getItem(storageKey);
      if (saved) {
        setText(saved);
      }
      setRestoredKey(storageKey);
    } catch {
      // Storage disabled. The composer still works; it just cannot remember.
    }
  }, [storageKey]);

  useEffect(() => {
    if (!storageKey || restoredKey !== storageKey) return;
    try {
      if (text === '') {
        sessionStorage.removeItem(storageKey);
      } else {
        sessionStorage.setItem(storageKey, text);
      }
    } catch {
      // As above.
    }
  }, [restoredKey, storageKey, text]);

  useEffect(() => {
    if (observedResult.current === state) return;
    observedResult.current = state;
    const attempt = submitted.current;
    submitted.current = null;
    if (!attempt || state.ok !== true || attempt.route !== composerRoute(window.location.href))
      return;

    // The committed write is not replayed, even if the author has started another draft.
    if (state.code !== 'SCHEDULED') track('post_created', attempt.analytics);

    if (attempt.edits === draftEdits.current) {
      // A warning is still a committed post. Do not let it invite another submit of the same draft.
      setText('');
      setPickerErrors([]);
      clear();
      setPollOpen(false);
      // Also remounts the extras (location, feeling, schedule), which share the key.
      setPollKey((key) => key + 1);
      formRef.current?.reset();
      setAudience('FOLLOWERS');
      setCustom([]);
    }

    // Preserve the first refresh. Only an exact committed receipt can ask for bounded rechecks.
    if (online && state.code !== 'SCHEDULED') {
      stopHomeRecheck.current?.();
      stopHomeRecheck.current = startHomeRecheck({
        receipt: state,
        currentHome: () => currentHome.current,
        refresh: () => router.refresh(),
      });
      router.refresh();
    }
  }, [state, clear, track, router, online]);

  const remaining = MAX_CHARS - Array.from(text).length;
  const over = remaining < 0;
  const showCounter = Array.from(text).length >= MAX_CHARS * COUNTER_THRESHOLD;
  const hasMedia = attachments.items.length > 0;
  const hasContent = text.trim() !== '' || attachments.ready.length > 0 || pollOpen;

  return (
    <form
      ref={formRef}
      action={formAction}
      onChangeCapture={noteNativeDraftEdit}
      onSubmit={(event) => {
        if (submitted.current) {
          event.preventDefault();
          return;
        }
        stopHomeRecheck.current?.();
        submitted.current = {
          route: composerRoute(window.location.href),
          edits: draftEdits.current,
          analytics: {
            audience,
            mediaCount: attachments.ready.length,
            bodyLength: Array.from(text.trim()).length,
            kind: pollOpen
              ? 'POLL'
              : attachments.items.some((item) => item.video)
                ? 'VIDEO'
                : attachments.ready.length > 0
                  ? 'IMAGE'
                  : 'TEXT',
          },
        };
      }}
      className="nx-card p-16"
    >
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
            editText(event.target.value);
            autocomplete.onInput(event.target);
          }}
          onKeyDown={autocomplete.onKeyDown}
          onClick={(event) => autocomplete.onInput(event.currentTarget)}
          onSelect={(event) => autocomplete.onInput(event.currentTarget)}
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
        <PollEditor
          key={pollKey}
          maxOptions={pollOptionsMax}
          onDraftEdit={noteDraftEdit}
          onRemove={() => {
            noteDraftEdit();
            setPollOpen(false);
          }}
        />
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

      <ComposerExtras
        key={`extras-${pollKey}`}
        feelings={feelings}
        pollOpen={pollOpen}
        canSchedule={canSchedule}
        onSchedulingChange={setScheduling}
        onDraftEdit={noteDraftEdit}
      />

      {state.error ? (
        <p role="alert" className="mt-8 text-sm text-danger">
          {state.error}
        </p>
      ) : null}

      {state.ok && state.publishedPostId ? (
        <p role="status" className="mt-8 text-sm text-text-muted">
          {t(state.publishedFeedPending ? 'composer.publishedFeedPending' : 'composer.published')}{' '}
          <Link
            href={`/p/${state.publishedPostId}`}
            prefetch={false}
            className="nx-focusable rounded-sm text-accent-text underline"
          >
            {t('composer.openPublishedPost')}
          </Link>
        </p>
      ) : null}

      {state.ok && state.code === 'SCHEDULED' ? (
        <p aria-live="polite" className="mt-8 text-sm text-text-muted">
          {t('composer.scheduled')}{' '}
          <Link href="/scheduled" className="nx-focusable rounded-sm text-accent-text underline">
            {t('scheduled.title')}
          </Link>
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
          <input
            ref={gifFileRef}
            id="composer-gif"
            type="file"
            accept="image/gif"
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(event) => {
              if (event.target.files) {
                setPickerErrors(attachments.add(event.target.files));
              }
              event.target.value = '';
            }}
          />
          <button
            type="button"
            className="nx-btn-ghost px-8 py-4 text-sm"
            onClick={() => setGifOpen(true)}
            disabled={
              pollOpen ||
              attachments.items.length >= MAX_PHOTOS ||
              attachments.items.some((item) => item.video)
            }
            aria-describedby={pollOpen ? 'composer-exclusive' : undefined}
          >
            {t('composer.addGif')}
          </button>
          <button
            type="button"
            className="nx-btn-ghost px-8 py-4 text-sm"
            onClick={() => {
              noteDraftEdit();
              setPollOpen(true);
            }}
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
            scheduling={scheduling}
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

      <GifPicker
        open={gifOpen}
        onClose={() => setGifOpen(false)}
        searchEnabled={gifSearch}
        provider={gifProvider}
        onChooseFile={() => gifFileRef.current?.click()}
        onPick={(gif) => {
          const problem = attachments.addProviderGif(gif);
          setPickerErrors(problem ? [problem] : []);
        }}
      />

      <CustomAudiencePicker
        open={customOpen}
        onClose={() => setCustomOpen(false)}
        selected={custom}
        onChange={(selection) => {
          noteDraftEdit();
          setCustom(selection);
        }}
      />
    </form>
  );
}
