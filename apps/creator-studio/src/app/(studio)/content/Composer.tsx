'use client';

import Link from 'next/link';
import { useActionState, useCallback, useEffect, useState } from 'react';
import { createPost, type ComposerState } from './actions';
import { OwnedMediaPicker } from './OwnedMediaPicker';
import type { OwnedMediaChoice } from './owned-media';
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
}: {
  maxChars: number;
  pages?: PublishablePage[];
  canSchedule?: boolean;
  maxMedia?: number;
}) {
  const [state, action, pending] = useActionState<ComposerState, FormData>(createPost, {});
  const [body, setBody] = useState('');
  const [audience, setAudience] = useState('PUBLIC');
  const [authorPageId, setAuthorPageId] = useState('');
  const [scheduling, setScheduling] = useState(false);
  const [when, setWhen] = useState('');
  const [readbackChecked, setReadbackChecked] = useState(false);
  const [selectedMedia, setSelectedMedia] = useState<OwnedMediaChoice[]>([]);
  const [pickerEpoch, setPickerEpoch] = useState('draft');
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
  const scheduleUnavailable = scheduling && !canSchedule && !asPage;

  useEffect(() => {
    setReadbackChecked(false);
  }, [state]);

  // Clear the field once a post is created. Keyed on the returned id so a second identical post is
  // still cleared.
  useEffect(() => {
    if (state.createdId) {
      setBody('');
      setSelectedMedia([]);
      setPickerEpoch(state.createdId);
      setAudience('PUBLIC');
      setWhen('');
      setScheduling(false);
      // The identity selector is deliberately NOT reset. Somebody posting for a page usually posts for it
      // again, and silently reverting to their own account between posts is how a personal update ends up
      // on a brand's timeline.
    }
  }, [state.createdId]);

  const mediaMax = Number.isSafeInteger(maxMedia) && maxMedia > 0 ? maxMedia : 0;
  const remaining = maxChars - [...body].length;
  const over = remaining < 0;

  return (
    <form ref={keepDraftOnReset} action={action} className="nx-card mb-24 space-y-12 p-16">
      <input type="hidden" name="publicationIdentity" value={asPage ? 'page' : 'personal'} />
      <input
        type="hidden"
        name="publicationIntent"
        value={schedule || scheduleUnavailable ? 'later' : 'now'}
      />
      {state.unconfirmed && readbackChecked ? (
        <input type="hidden" name="retryAfterReadback" value="yes" />
      ) : null}
      {state.error ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {state.error}
        </p>
      ) : null}
      {state.unconfirmed ? (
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
          id="body"
          name="body"
          rows={3}
          className="nx-input resize-y"
          placeholder="Share an update…"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          aria-describedby="composer-count"
        />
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
          selected={selectedMedia}
          max={mediaMax}
          onChange={setSelectedMedia}
          disabled={pending}
        />
      ) : null}

      <div className="flex flex-wrap items-center gap-12">
        {pages.length > 0 ? (
          <div>
            <label htmlFor="authorPageId" className="sr-only">
              Publish as
            </label>
            <select
              id="authorPageId"
              name="authorPageId"
              className="nx-input w-auto"
              value={authorPageId}
              onChange={(event) => setAuthorPageId(event.target.value)}
            >
              <option value="">Post as yourself</option>
              {pages.map((page) => (
                <option key={page.pageId} value={page.pageId}>
                  {page.name}
                </option>
              ))}
            </select>
          </div>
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
        {canSchedule && !asPage ? (
          <label className="flex min-h-tap items-center gap-8 text-sm text-text">
            <input
              type="checkbox"
              className="nx-focusable"
              checked={scheduling}
              onChange={(event) => setScheduling(event.target.checked)}
              aria-controls="composer-schedule"
            />
            Schedule for later
          </label>
        ) : null}
        {scheduleUnavailable ? (
          <div className="space-y-4 text-sm">
            <p role="alert">Scheduling is no longer available. Your draft is still here.</p>
            <button type="button" className="nx-btn-secondary" onClick={() => setScheduling(false)}>
              Choose to publish now instead
            </button>
          </div>
        ) : null}
        <button
          type="submit"
          className="nx-btn-primary ml-auto"
          disabled={
            pending ||
            scheduleUnavailable ||
            over ||
            (body.trim().length === 0 && selectedMedia.length === 0) ||
            selectedMedia.length > mediaMax ||
            (schedule && !scheduleInstant) ||
            (Boolean(state.unconfirmed) && !readbackChecked)
          }
        >
          {pending ? (schedule ? 'Scheduling…' : 'Posting…') : schedule ? 'Schedule' : 'Post'}
        </button>
      </div>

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
              onChange={(event) => setWhen(event.target.value)}
              required
              aria-invalid={Boolean(state.scheduleError)}
              aria-describedby={`composer-when-hint${state.scheduleError ? ' composer-when-error' : ''}`}
            />
          </div>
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
