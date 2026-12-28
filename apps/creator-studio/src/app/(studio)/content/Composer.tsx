'use client';

import Link from 'next/link';
import { useActionState, useCallback, useEffect, useRef, useState } from 'react';
import { createPost, type ComposerState } from './actions';
import { OwnedMediaPicker } from './OwnedMediaPicker';
import { useComposerSuggestions } from './useComposerSuggestions';
import { draftPreview } from './draft-preview';
import { finalizedPlaceName } from './place-draft';
import {
  checkedPrivacy,
  DEFAULT_PRIVACY,
  REPLY_OPTIONS,
  pageReplyScopeAllowed,
  type PostPrivacy,
} from './post-privacy';
import { finalizedPoll, newPollDraft, pollOptionsLimit, type PollDraft } from './poll-draft';
import type { OwnedMediaChoice } from './owned-media';
import {
  createDraft,
  draftStorageKey,
  readDraft,
  saveDraft,
  discardDraft,
  restoredTime,
  tabDraftStorage,
  type StudioDraft,
} from './draft-storage';
import {
  SCHEDULE_MAX_LEAD_DAYS,
  SCHEDULE_MIN_LEAD_MINUTES,
  localToInstant,
  toLocalInput,
} from './schedule-copy';

const AUDIENCE_OPTIONS: { value: string; label: string }[] = [
  { value: 'PUBLIC', label: 'Public' },
  { value: 'FOLLOWERS', label: 'Followers' },
  { value: 'FRIENDS', label: 'Friends' },
  { value: 'CLOSE_FRIENDS', label: 'Close friends' },
  { value: 'PRIVATE', label: 'Only me' },
];

/** A page the signed-in creator may publish from. */
export interface PublishablePage {
  pageId: string;
  name: string;
}

/**
 * The post composer.
 *
 * A client component because it owns interaction the server cannot: a live character count against the
 * server's real limit, and clearing the textarea on success. The submit itself is a server action, so
 * the access token never reaches the browser — the composer never sees it.
 *
 * The character limit is passed in from `GET /meta/config` rather than hardcoded, so the count is
 * honest about the limit the server will actually enforce.
 *
 * <h2>Publishing as a page</h2>
 * `pages` lists only the pages this creator can publish from *right now* — the server computes that from
 * role and page state together, so a page they hold ANALYST on and a page still in draft are both absent.
 * Rendering every page and refusing on submit would be the same information delivered as a failure.
 *
 * When a page is selected the audience control is replaced rather than disabled. A page post is always
 * public and the server refuses any other audience, so leaving a Followers option visible would offer a
 * choice that does not exist.
 *
 * <h2>Scheduling</h2>
 * `canSchedule` is `ProfileView.canSchedulePosts` from `/users/me` — the same permission check
 * `POST /posts` with `scheduledFor` runs. Without it the scheduler is not rendered at all, so no
 * `scheduledFor` is ever submitted; the server still refuses one if crafted.
 */
export function Composer({
  maxChars,
  pages = [],
  canSchedule = false,
  maxMedia = 0,
  maxPollOptions = 0,
  draftOwner,
}: {
  maxChars: number;
  pages?: PublishablePage[];
  canSchedule?: boolean;
  maxMedia?: number;
  maxPollOptions?: number;
  /** Exact originating actor; an unverified identity can draft, but not publish. */
  draftOwner?: string;
}) {
  const [state, action, pending] = useActionState<ComposerState, FormData>(createPost, {});
  const [body, setBody] = useState('');
  const [audience, setAudience] = useState('PUBLIC');
  const [authorPageId, setAuthorPageId] = useState('');
  const [scheduling, setScheduling] = useState(false);
  const [when, setWhen] = useState('');
  const [readbackChecked, setReadbackChecked] = useState(false);
  const [selectedMedia, setSelectedMedia] = useState<OwnedMediaChoice[]>([]);
  const [poll, setPoll] = useState<PollDraft | null>(null);
  const [privacy, setPrivacy] = useState<PostPrivacy | null>(null);
  const [placeName, setPlaceName] = useState('');
  const [previewOpen, setPreviewOpen] = useState(false);
  const validPlace = finalizedPlaceName(placeName) !== null;
  const selectedPrivacy = privacy ?? DEFAULT_PRIVACY;
  const [pickerEpoch, setPickerEpoch] = useState('draft');
  const storageKey = draftStorageKey(draftOwner);
  const [restoredKey, setRestoredKey] = useState<string | null>(null);
  const [invalidDraft, setInvalidDraft] = useState(false);
  const [storageProblem, setStorageProblem] = useState(false);
  const [storageDisabled, setStorageDisabled] = useState(false);
  const [restoredReview, setRestoredReview] = useState(false);
  const [mediaNeedsReview, setMediaNeedsReview] = useState(false);
  const [timeNeedsReview, setTimeNeedsReview] = useState(false);
  const submitGate = useRef(false);
  const submitted = useRef<StudioDraft | null>(null);
  const observed = useRef(state);
  const clearing = useRef(false);
  const savedInstant = useRef('');
  const ready = storageKey === null || restoredKey === storageKey;
  // React calls native form.reset() after a function action, even when the returned state reports
  // a refusal. Cancel that form's automatic reset: otherwise the remaining draft can silently
  // revert from a private audience to the first option. Only a created post clears draft fields.
  const keepDraftOnReset = useCallback((form: HTMLFormElement | null) => {
    if (!form) return;
    const keepDraft = (event: Event) => event.preventDefault();
    form.addEventListener('reset', keepDraft);
    return () => form.removeEventListener('reset', keepDraft);
  }, []);
  const asPage = authorPageId !== '';
  // Page posts cannot be scheduled (the server answers NOT_SCHEDULABLE), so the option is withdrawn
  // rather than offered and refused.
  const schedule = canSchedule && scheduling && !asPage;
  const scheduleInstant = schedule ? localToInstant(when) : '';
  // If the permission changed while this draft was being scheduled, require a deliberate change to
  // immediate publication. A rerender alone must not turn a scheduled draft into a post now.
  const scheduleUnavailable = scheduling && (!canSchedule || asPage);
  const pageUnavailable = asPage && !pages.some((page) => page.pageId === authorPageId);
  const reviewRequired = Boolean(state.unconfirmed) || restoredReview;
  const textRef = useRef<HTMLTextAreaElement | null>(null);
  const editingBlocked = pending || !ready || invalidDraft || (reviewRequired && !readbackChecked);
  const suggestions = useComposerSuggestions(
    textRef,
    body,
    setBody,
    draftOwner,
    !editingBlocked,
    maxChars,
  );
  const suggestionListId = 'studio-composer-suggestions';
  const mediaMax = Number.isSafeInteger(maxMedia) && maxMedia > 0 ? maxMedia : 0;
  const pollLimit = pollOptionsLimit({ pollOptionsMax: maxPollOptions });
  const privacyAvailable = !asPage || pageReplyScopeAllowed(selectedPrivacy.replySettings);
  const pollAvailable =
    !poll || (!scheduling && selectedMedia.length === 0 && Boolean(finalizedPoll(poll, pollLimit)));
  const remaining = maxChars - [...body].length;
  const over = remaining < 0;
  const blocked =
    !storageKey ||
    pending ||
    !ready ||
    invalidDraft ||
    pageUnavailable ||
    scheduleUnavailable ||
    mediaNeedsReview ||
    timeNeedsReview ||
    over ||
    !pollAvailable ||
    !privacyAvailable ||
    !validPlace ||
    (body.trim().length === 0 && selectedMedia.length === 0 && !poll) ||
    selectedMedia.length > mediaMax ||
    (schedule && !scheduleInstant) ||
    (reviewRequired && !readbackChecked);

  const preview = previewOpen
    ? draftPreview({
        body,
        identity: asPage
          ? (pages.find((page) => page.pageId === authorPageId)?.name ??
            'Publishing page needs review')
          : storageKey
            ? 'Personal account'
            : 'Personal account needs verification',
        audience: asPage
          ? 'Public (page post)'
          : (AUDIENCE_OPTIONS.find((option) => option.value === audience)?.label ??
            'Audience needs review'),
        asPage,
        scheduling,
        scheduleInstant,
        selected: selectedMedia,
        poll,
        pollLimit,
        privacy: selectedPrivacy,
        placeName,
        blocked,
      })
    : null;

  useEffect(() => {
    if (!storageKey) return;
    const result = readDraft(tabDraftStorage(), storageKey);
    if (result.status === 'ready') {
      const d = result.draft,
        t = restoredTime(d);
      setBody(d.body);
      setPoll(d.poll ?? null);
      setPrivacy(d.privacy ?? null);
      setPlaceName(d.placeName ?? '');
      setAudience(d.audience);
      setAuthorPageId(d.authorPageId);
      setScheduling(d.scheduling);
      setWhen(t.when);
      setTimeNeedsReview(t.requiresReview);
      savedInstant.current = d.scheduledFor;
      // Revalidate saved media by explicitly reselecting from the current library. Never persist signed URLs/cursors.
      setSelectedMedia(d.media.map((m) => ({ ...m, sourceCursor: null })));
      setMediaNeedsReview(d.media.length > 0);
      setRestoredReview(d.reviewRequired);
    } else if (result.status === 'invalid') setInvalidDraft(true);
    else if (result.status === 'unavailable') {
      setStorageProblem(true);
      setStorageDisabled(true);
    }
    setRestoredKey(storageKey);
  }, [storageKey]);

  // A native receipt clears only the submitted draft; another current draft is retained.
  useEffect(() => {
    if (observed.current === state) return;
    observed.current = state;
    const attempted = submitted.current;
    submitted.current = null;
    submitGate.current = false;
    setReadbackChecked(false);
    setRestoredReview(Boolean(state.unconfirmed));
    if (state.createdId) {
      const current = createDraft(
        body,
        audience,
        authorPageId,
        scheduling,
        when,
        selectedMedia,
        false,
        poll,
        privacy,
        placeName,
      );
      if (
        !attempted ||
        JSON.stringify({ ...attempted, reviewRequired: false }) === JSON.stringify(current)
      ) {
        clearing.current = true;
        if (storageKey && !storageDisabled && !discardDraft(tabDraftStorage(), storageKey))
          setStorageProblem(true);
        setBody('');
        setPoll(null);
        setPrivacy(null);
        setPlaceName('');
        setPreviewOpen(false);
        setSelectedMedia([]);
        setPickerEpoch(state.createdId);
        setAudience('PUBLIC');
        setWhen('');
        setScheduling(false);
        setMediaNeedsReview(false);
        setTimeNeedsReview(false);
        // Continue posting as the chosen identity, but never persist an empty draft.
      }
    }
  }, [
    state,
    body,
    audience,
    authorPageId,
    scheduling,
    when,
    selectedMedia,
    poll,
    privacy,
    placeName,
    storageKey,
    storageDisabled,
  ]);

  useEffect(() => {
    if (!storageKey || restoredKey !== storageKey || invalidDraft || storageDisabled) return;
    if (clearing.current) {
      if (body !== '' || selectedMedia.length > 0 || poll || privacy || placeName) return;
      clearing.current = false;
    }
    const draft = createDraft(
      body,
      audience,
      authorPageId,
      scheduling,
      when,
      selectedMedia,
      reviewRequired || submitGate.current,
      poll,
      privacy,
      placeName,
    );
    const retained =
      draft && timeNeedsReview ? { ...draft, scheduledFor: savedInstant.current } : draft;
    setStorageProblem(!saveDraft(tabDraftStorage(), storageKey, retained));
  }, [
    state,
    storageKey,
    restoredKey,
    invalidDraft,
    storageDisabled,
    timeNeedsReview,
    body,
    audience,
    authorPageId,
    scheduling,
    when,
    selectedMedia,
    poll,
    privacy,
    placeName,
    reviewRequired,
  ]);

  function discardCurrent() {
    if (pending || submitGate.current) return;
    if (storageKey && !storageDisabled && !discardDraft(tabDraftStorage(), storageKey))
      setStorageProblem(true);
    setBody('');
    setPoll(null);
    setPrivacy(null);
    setPlaceName('');
    setPreviewOpen(false);
    setAudience('PUBLIC');
    setAuthorPageId('');
    setScheduling(false);
    setWhen('');
    setSelectedMedia([]);
    setMediaNeedsReview(false);
    setTimeNeedsReview(false);
    setInvalidDraft(false);
    // A prior uncertain server action remains gated by explicit readback in this mounted form.
    setRestoredReview(false);
    setReadbackChecked(false);
  }

  return (
    <form
      ref={keepDraftOnReset}
      action={action}
      onSubmit={(event) => {
        if (blocked || submitGate.current) {
          event.preventDefault();
          return;
        }
        submitGate.current = true;
        const draft = createDraft(
          body,
          audience,
          authorPageId,
          scheduling,
          when,
          selectedMedia,
          true,
          poll,
          privacy,
          placeName,
        );
        submitted.current = draft;
        if (storageKey && !storageDisabled && !saveDraft(tabDraftStorage(), storageKey, draft))
          setStorageProblem(true);
      }}
      className="nx-card mb-24 space-y-12 p-16"
    >
      {!storageKey ? (
        <p role="alert" className="text-sm text-text-muted">
          Your publishing identity could not be confirmed. You can keep drafting; reload the
          composer before publishing.
        </p>
      ) : null}
      {storageProblem ? (
        <p role="alert" className="text-sm text-text-muted">
          This tab could not save your draft. Keep it open while posting.
        </p>
      ) : null}
      {!ready ? (
        <p role="status" className="text-sm text-text-muted">
          Restoring your draft…
        </p>
      ) : null}
      {invalidDraft ? (
        <p role="alert" className="text-sm text-danger">
          The saved draft could not be confirmed. Discard it explicitly to start again.
        </p>
      ) : null}
      {storageKey &&
      (invalidDraft ||
        body !== '' ||
        selectedMedia.length > 0 ||
        poll ||
        privacy ||
        placeName ||
        restoredReview) ? (
        <button
          type="button"
          className="nx-btn-ghost text-xs"
          disabled={pending || !ready}
          onClick={discardCurrent}
        >
          Discard saved draft
        </button>
      ) : null}
      {mediaNeedsReview ? (
        <div className="space-y-4 text-sm">
          <p role="alert">
            Restored media selections need review. Remove them explicitly, then choose any files you
            still want from the current library.
          </p>
          <button
            type="button"
            className="nx-btn-secondary"
            disabled={editingBlocked}
            onClick={() => {
              setSelectedMedia([]);
              setMediaNeedsReview(false);
            }}
          >
            Remove restored media selections
          </button>
        </div>
      ) : null}
      {storageKey && draftOwner ? (
        <input type="hidden" name="draftOwner" value={draftOwner} />
      ) : null}
      <input type="hidden" name="publicationIdentity" value={asPage ? 'page' : 'personal'} />
      <input
        type="hidden"
        name="publicationIntent"
        value={schedule || scheduleUnavailable ? 'later' : 'now'}
      />
      {reviewRequired && readbackChecked ? (
        <input type="hidden" name="retryAfterReadback" value="yes" />
      ) : null}
      {state.error ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {state.error}
        </p>
      ) : null}
      {reviewRequired ? (
        <div className="space-y-8 rounded-md border border-border p-12 text-sm">
          <p>
            Check both lists in a new tab without losing this draft. If you find the post, verify
            its author, audience and publication time before trying again.
          </p>
          <div className="flex flex-wrap gap-12">
            <Link
              href="/content"
              target="_blank"
              rel="noopener noreferrer"
              className="nx-focusable underline"
            >
              Recent posts
            </Link>
            <Link
              href="/content/scheduled"
              target="_blank"
              rel="noopener noreferrer"
              className="nx-focusable underline"
            >
              Scheduled posts
            </Link>
          </div>
          <label className="flex min-h-tap items-center gap-8">
            <input
              id="composer-readback-check"
              type="checkbox"
              checked={readbackChecked}
              onChange={(e) => setReadbackChecked(e.target.checked)}
            />
            I checked the lists and did not find this post.
          </label>
        </div>
      ) : null}
      {placeName ? <input type="hidden" name="postLocationName" value={placeName} /> : null}
      {privacy ? <input type="hidden" name="postPrivacy" value={JSON.stringify(privacy)} /> : null}
      {poll ? <input type="hidden" name="pollDraft" value={JSON.stringify(poll)} /> : null}
      {selectedMedia.map((choice) => (
        <div key={choice.assetId}>
          <input type="hidden" name="mediaAssetIds" value={choice.assetId} />
          <input
            type="hidden"
            name={`mediaCursor:${choice.assetId}`}
            value={choice.sourceCursor ?? ''}
          />
        </div>
      ))}
      {state.createdId ? (
        <p role="status" className="rounded-md bg-success-subtle px-12 py-8 text-sm text-success">
          {state.scheduledFor ? (
            <>
              Scheduled for {new Date(state.scheduledFor).toLocaleString()}.{' '}
              <Link href="/content/scheduled" className="nx-focusable rounded-sm underline">
                See scheduled posts
              </Link>
            </>
          ) : (
            'Posted.'
          )}
        </p>
      ) : null}

      {state.createdId ? (
        <div className="flex flex-wrap gap-8">
          {!state.scheduledFor ? (
            <Link
              href={`/content/${encodeURIComponent(state.createdId)}`}
              className="nx-btn-secondary"
            >
              View post
            </Link>
          ) : null}
          <button
            type="button"
            className="nx-btn-secondary"
            onClick={() => window.location.reload()}
          >
            Refresh content list
          </button>
        </div>
      ) : null}
      <div>
        <label htmlFor="body" className="nx-label">
          Write a post
        </label>
        <textarea
          ref={textRef}
          id="body"
          name="body"
          rows={3}
          className="nx-input resize-y"
          placeholder="Share an update…"
          value={body}
          disabled={editingBlocked}
          onChange={(event) => {
            setBody(event.target.value);
            suggestions.input(event.target);
          }}
          onKeyDown={suggestions.onKeyDown}
          onClick={(event) => suggestions.input(event.currentTarget)}
          onSelect={(event) => suggestions.input(event.currentTarget)}
          onBlur={suggestions.close}
          onCompositionStart={suggestions.startComposition}
          onCompositionEnd={(event) => suggestions.endComposition(event.currentTarget)}
          aria-describedby="composer-count studio-composer-suggestion-status"
          aria-autocomplete="list"
          aria-controls={suggestions.open ? suggestionListId : undefined}
          aria-activedescendant={
            suggestions.open ? suggestionListId + '-' + String(suggestions.active) : undefined
          }
        />
        {suggestions.open ? (
          <ul
            id={suggestionListId}
            role="listbox"
            aria-label="Mention and hashtag suggestions"
            className="max-h-56 overflow-y-auto rounded-md border border-border bg-surface-raised p-4 shadow-sm"
          >
            {suggestions.items.map((suggestion, index) => (
              <li
                key={suggestion.value}
                id={suggestionListId + '-' + String(index)}
                role="option"
                aria-selected={index === suggestions.active}
                onPointerDown={(event) => {
                  if (!event.isPrimary || event.button !== 0) return;
                  event.preventDefault();
                  suggestions.choose(suggestion);
                }}
                onMouseMove={() => suggestions.setActive(index)}
                className={`min-h-tap cursor-pointer rounded-sm px-8 py-4 text-sm ${index === suggestions.active ? 'bg-accent-subtle' : 'hover:bg-surface-hover'}`}
              >
                {suggestion.name ? (
                  <span className="block font-medium">{suggestion.name}</span>
                ) : null}
                <span className="block text-text-muted" dir="auto">
                  {suggestions.sigil}
                  {suggestion.value}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        {suggestions.partial ? (
          <p className="px-8 py-4 text-xs text-text-muted">Suggestions may be incomplete.</p>
        ) : null}
        <p id="studio-composer-suggestion-status" className="sr-only" aria-live="polite">
          {suggestions.open
            ? `${suggestions.items.length} suggestions. Use arrow keys and Enter to choose.`
            : ''}
        </p>
        <div
          id="composer-count"
          className={`mt-4 text-right text-xs ${over ? 'text-danger' : 'text-text-subtle'}`}
        >
          {remaining} characters left
        </div>
      </div>

      {mediaMax > 0 || selectedMedia.length > 0 ? (
        <OwnedMediaPicker
          key={pickerEpoch}
          owner={draftOwner}
          selected={selectedMedia}
          max={mediaMax}
          onChange={setSelectedMedia}
          disabled={editingBlocked || mediaNeedsReview || Boolean(poll)}
        />
      ) : null}

      {poll ? (
        <fieldset
          className="space-y-8 rounded-md border border-border p-12"
          disabled={editingBlocked}
        >
          <legend className="nx-label">Poll</legend>
          <p className="text-sm text-text-muted">
            Polls publish immediately without media. The post text and poll question are optional.
          </p>
          <label className="block">
            <span className="nx-label">Poll question (optional)</span>
            <input
              className="nx-input"
              id="studio-poll-question"
              value={poll.question}
              maxLength={300}
              onChange={(event) => setPoll({ ...poll, question: event.target.value })}
            />
          </label>
          {poll.options.map((option, index) => (
            <div className="flex items-end gap-8" key={index}>
              <label className="flex-1">
                <span className="nx-label">Option {index + 1}</span>
                <input
                  className="nx-input"
                  id={`studio-poll-option-${index}`}
                  value={option}
                  maxLength={120}
                  onChange={(event) =>
                    setPoll({
                      ...poll,
                      options: poll.options.map((value, i) =>
                        i === index ? event.target.value : value,
                      ),
                    })
                  }
                />
              </label>
              <button
                type="button"
                className="nx-btn-ghost"
                disabled={poll.options.length <= 2}
                aria-label={`Remove poll option ${index + 1}`}
                onClick={() =>
                  setPoll({ ...poll, options: poll.options.filter((_, i) => i !== index) })
                }
              >
                Remove
              </button>
            </div>
          ))}
          <button
            type="button"
            className="nx-btn-secondary"
            disabled={poll.options.length >= pollLimit}
            onClick={() => setPoll({ ...poll, options: [...poll.options, ''] })}
          >
            Add poll option
          </button>
          <label className="flex items-center gap-8 text-sm">
            <input
              type="checkbox"
              id="studio-poll-multiple"
              checked={poll.multipleChoice}
              onChange={(event) => setPoll({ ...poll, multipleChoice: event.target.checked })}
            />{' '}
            Allow multiple choices
          </label>
          <label className="block">
            <span className="nx-label">Voting duration</span>
            <select
              className="nx-input"
              id="studio-poll-duration"
              value={poll.durationSeconds}
              onChange={(event) =>
                setPoll({ ...poll, durationSeconds: Number(event.target.value) })
              }
            >
              {![300, 3600, 86400, 259200, 604800].includes(poll.durationSeconds) ? (
                <option value={poll.durationSeconds}>{poll.durationSeconds} seconds</option>
              ) : null}
              <option value={300}>5 minutes</option>
              <option value={3600}>1 hour</option>
              <option value={86400}>1 day</option>
              <option value={259200}>3 days</option>
              <option value={604800}>7 days</option>
            </select>
          </label>
          {!pollAvailable ? (
            <p className="text-xs text-text-muted">
              Use distinct, non-empty options within the current option limit, and remove media or
              scheduling before posting.
            </p>
          ) : null}
          <button type="button" className="nx-btn-ghost" onClick={() => setPoll(null)}>
            Remove poll
          </button>
        </fieldset>
      ) : pollLimit >= 2 ? (
        <div className="space-y-4">
          <button
            type="button"
            className="nx-btn-secondary"
            disabled={editingBlocked || scheduling || selectedMedia.length > 0}
            onClick={() => setPoll(newPollDraft())}
          >
            Add poll
          </button>
          {scheduling || selectedMedia.length > 0 ? (
            <p className="text-xs text-text-muted">
              Remove scheduling and attachments to add a poll.
            </p>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-12">
        {pages.length > 0 || asPage ? (
          <div>
            <label htmlFor="authorPageId" className="sr-only">
              Publish as
            </label>
            <select
              id="authorPageId"
              name="authorPageId"
              className="nx-input w-auto"
              value={authorPageId}
              disabled={editingBlocked}
              onChange={(event) => setAuthorPageId(event.target.value)}
            >
              <option value="">Post as yourself</option>
              {pageUnavailable ? (
                <option value={authorPageId} disabled>
                  Saved publishing page unavailable
                </option>
              ) : null}
              {pages.map((page) => (
                <option key={page.pageId} value={page.pageId}>
                  {page.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        {pageUnavailable ? (
          <p role="alert" className="text-sm text-danger">
            Your saved publishing page is unavailable. Choose an identity deliberately before
            posting.
          </p>
        ) : null}
        {asPage ? (
          /*
            Not a disabled <select>. A page post is public and cannot be anything else, so a greyed-out
            audience control would imply the choice exists and is temporarily unavailable. This states the
            rule instead, and `aria-live` announces it when the identity changes.
          */
          <p className="text-xs text-text-muted" aria-live="polite">
            Posts from a page are public.
          </p>
        ) : (
          <div>
            <label htmlFor="audience" className="sr-only">
              Audience
            </label>
            <select
              id="audience"
              name="audience"
              className="nx-input w-auto"
              value={audience}
              disabled={editingBlocked}
              onChange={(event) => setAudience(event.target.value)}
            >
              {AUDIENCE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="basis-full space-y-4">
          <label htmlFor="studio-place-label" className="nx-label">
            Place name (optional)
          </label>
          <input
            id="studio-place-label"
            className="nx-input"
            value={placeName}
            maxLength={320}
            disabled={editingBlocked}
            onChange={(event) => setPlaceName(event.target.value)}
            aria-describedby="studio-place-note"
            aria-invalid={!validPlace}
            autoComplete="off"
          />
          <p id="studio-place-note" className="text-xs text-text-muted">
            Only the place name you type is attached. It is visible to anyone who can view the post.
            Avoid precise private addresses; no GPS or location lookup is used.
          </p>
          {!validPlace ? (
            <p className="text-xs text-danger">
              Use a place name of up to 160 characters without control characters.
            </p>
          ) : null}
          {placeName ? (
            <button
              type="button"
              className="nx-btn-ghost text-xs"
              disabled={editingBlocked}
              onClick={() => setPlaceName('')}
            >
              Remove place name
            </button>
          ) : null}
        </div>
        <fieldset
          className="basis-full space-y-8 rounded-md border border-border p-12"
          disabled={editingBlocked}
        >
          <legend className="nx-label">Replies and sharing</legend>
          <label className="block">
            <span className="nx-label">Who can reply?</span>
            <select
              id="studio-reply-settings"
              className="nx-input"
              value={selectedPrivacy.replySettings}
              onChange={(event) => {
                const next = checkedPrivacy({
                  ...selectedPrivacy,
                  replySettings: event.target.value,
                });
                if (next && (!asPage || pageReplyScopeAllowed(next.replySettings)))
                  setPrivacy(next);
              }}
            >
              {!privacyAvailable ? (
                <option value={selectedPrivacy.replySettings} disabled>
                  Personal reply setting unavailable for pages
                </option>
              ) : null}
              {REPLY_OPTIONS.filter((option) => !asPage || pageReplyScopeAllowed(option.value)).map(
                (option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ),
              )}
            </select>
          </label>
          {!privacyAvailable ? (
            <p role="alert" className="text-sm text-danger">
              Choose a page reply setting deliberately or return to your personal post. Your
              selection has not changed.
            </p>
          ) : null}
          <p className="text-xs text-text-muted">
            The audience and account restrictions still apply. The post author can reply to their
            own post.
          </p>
          <label className="flex items-start gap-8 text-sm">
            <input
              id="studio-allow-reshare"
              type="checkbox"
              checked={selectedPrivacy.allowReshare}
              onChange={(event) =>
                setPrivacy({ ...selectedPrivacy, allowReshare: event.target.checked })
              }
            />
            <span>Allow other people to reshare when otherwise permitted</span>
          </label>
          <p className="text-xs text-text-muted">This does not expand who can view your post.</p>
        </fieldset>
        {canSchedule && !asPage ? (
          <label className="flex min-h-tap items-center gap-8 text-sm text-text">
            <input
              type="checkbox"
              className="nx-focusable"
              checked={scheduling}
              disabled={editingBlocked || Boolean(poll)}
              onChange={(event) => {
                setScheduling(event.target.checked);
                if (!event.target.checked) setTimeNeedsReview(false);
              }}
              aria-controls="composer-schedule"
            />
            Schedule for later
          </label>
        ) : null}
        {scheduleUnavailable ? (
          <div className="space-y-4 text-sm">
            <p role="alert">
              Scheduling is no longer available for the selected identity. Your draft is still here.
            </p>
            <button
              type="button"
              className="nx-btn-secondary"
              disabled={editingBlocked}
              onClick={() => {
                setScheduling(false);
                setTimeNeedsReview(false);
              }}
            >
              Choose to publish now instead
            </button>
          </div>
        ) : null}
        <button
          type="button"
          className="nx-btn-secondary"
          disabled={!ready || invalidDraft}
          aria-expanded={previewOpen}
          aria-controls="composer-draft-preview"
          onClick={() => setPreviewOpen(!previewOpen)}
        >
          {previewOpen ? 'Close draft preview' : 'Preview draft'}
        </button>
        <button type="submit" className="nx-btn-primary ml-auto" disabled={blocked}>
          {pending ? (schedule ? 'Scheduling…' : 'Posting…') : schedule ? 'Schedule' : 'Post'}
        </button>
      </div>

      {preview ? (
        <section
          id="composer-draft-preview"
          aria-labelledby="composer-preview-title"
          className="space-y-8 rounded-md border border-border bg-surface-raised p-16"
        >
          <h2 id="composer-preview-title" className="text-base font-semibold text-text">
            Draft preview
          </h2>
          <p className="text-xs text-text-muted">
            This is a local review of your current draft, not the final public post. Nothing is
            published or uploaded by previewing.
          </p>
          <dl className="grid gap-8 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-text-muted">Publishing as</dt>
              <dd>{preview.identity}</dd>
            </div>
            <div>
              <dt className="text-text-muted">Audience</dt>
              <dd>{preview.audience}</dd>
            </div>
            <div>
              <dt className="text-text-muted">Timing</dt>
              <dd>{preview.timing}</dd>
            </div>
            <div>
              <dt className="text-text-muted">Replies</dt>
              <dd>{preview.reply}</dd>
            </div>
            <div>
              <dt className="text-text-muted">Resharing</dt>
              <dd>{preview.sharing}</dd>
            </div>
            {preview.place ? (
              <div>
                <dt className="text-text-muted">Place name</dt>
                <dd className="break-words">{preview.place}</dd>
              </div>
            ) : null}
          </dl>
          {preview.body ? (
            <p className="whitespace-pre-wrap break-words text-base text-text">{preview.body}</p>
          ) : (
            <p className="text-sm text-text-muted">No caption entered.</p>
          )}
          {preview.attachments.length ? (
            <div>
              <p className="nx-label">Selected attachments in order</p>
              <ol className="list-decimal space-y-4 pl-24">
                {preview.attachments.map((attachment, index) => (
                  <li key={index} className="break-words">
                    {attachment.label}
                    {attachment.altText ? ' · ' + attachment.altText : ''}
                  </li>
                ))}
              </ol>
              <p className="text-xs text-text-muted">Attachment labels only. No media fetched.</p>
            </div>
          ) : null}
          {preview.poll ? (
            <div>
              <p className="nx-label">
                Poll · {preview.poll.multipleChoice ? 'Multiple choices' : 'Single choice'}
              </p>
              {preview.poll.question ? (
                <p className="break-words">{preview.poll.question}</p>
              ) : null}
              <ol className="list-decimal space-y-4 pl-24">
                {preview.poll.options.map((option, index) => (
                  <li key={index} className="break-words">
                    {option}
                  </li>
                ))}
              </ol>
              <p className="text-xs text-text-muted">
                Voting duration: {preview.poll.durationSeconds} seconds
              </p>
            </div>
          ) : preview.pollIncomplete ? (
            <p className="text-sm text-text-muted">Poll options need review.</p>
          ) : null}
          {preview.blocked ? (
            <p className="text-sm text-text-muted">
              This draft is not ready to publish. Review the composer before continuing.
            </p>
          ) : null}
        </section>
      ) : null}
      {schedule ? (
        <div id="composer-schedule" className="flex flex-wrap items-end gap-8">
          <div>
            <label htmlFor="composer-when" className="nx-label">
              Publish at (your local time)
            </label>
            <input
              id="composer-when"
              type="datetime-local"
              className="nx-input w-auto"
              value={when}
              min={toLocalInput(new Date(Date.now() + SCHEDULE_MIN_LEAD_MINUTES * 60_000))}
              max={toLocalInput(new Date(Date.now() + SCHEDULE_MAX_LEAD_DAYS * 86_400_000))}
              disabled={editingBlocked}
              onChange={(event) => {
                setWhen(event.target.value);
                setTimeNeedsReview(false);
              }}
              required
              aria-invalid={Boolean(state.scheduleError)}
              aria-describedby={`composer-when-hint${state.scheduleError ? ' composer-when-error' : ''}`}
            />
          </div>
          {timeNeedsReview ? (
            <p role="alert" className="text-sm text-danger">
              Review the restored time and choose it again.
            </p>
          ) : null}
          <p id="composer-when-hint" className="w-full text-xs text-text-subtle">
            At least {SCHEDULE_MIN_LEAD_MINUTES} minutes and at most {SCHEDULE_MAX_LEAD_DAYS} days
            ahead. Polls, page posts and community posts can&rsquo;t be scheduled.
          </p>
          {state.scheduleError ? (
            <p id="composer-when-error" className="w-full text-xs text-danger">
              {state.scheduleError}
            </p>
          ) : null}
          {/* The instant, computed here because only the browser knows the creator's zone. */}
          <input type="hidden" name="scheduledFor" value={scheduleInstant} />
        </div>
      ) : null}
    </form>
  );
}
