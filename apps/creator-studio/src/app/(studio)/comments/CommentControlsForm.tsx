'use client';

import { useActionState } from 'react';
import { updateCommentControls, type ControlsState } from './actions';
import type { CommentControls, PrivacyLevel } from '@/lib/types';

const WHO_CAN_COMMENT: { value: PrivacyLevel; label: string }[] = [
  { value: 'EVERYONE', label: 'Everyone' },
  { value: 'FOLLOWERS', label: 'People who follow you' },
  { value: 'FRIENDS', label: 'Friends' },
  { value: 'FRIENDS_OF_FRIENDS', label: 'Friends and their friends' },
  { value: 'CLOSE_FRIENDS', label: 'Close friends' },
  { value: 'NO_ONE', label: 'No one' },
];

/*
 * `holdForReviewFrom` names who is TRUSTED; NO_ONE means nobody is held. Every option is phrased as the
 * behaviour a person would pick, so nobody has to reason about the stored value — the same wording rule the
 * column comment in V1005 sets.
 */
const HOLD_FROM: { value: PrivacyLevel; label: string }[] = [
  { value: 'NO_ONE', label: 'Don’t hold any comments' },
  { value: 'FOLLOWERS', label: 'Hold comments from people who don’t follow you' },
  { value: 'FRIENDS', label: 'Hold comments from people who aren’t your friends' },
  {
    value: 'FRIENDS_OF_FRIENDS',
    label: 'Hold comments from people outside your friends and theirs',
  },
  { value: 'CLOSE_FRIENDS', label: 'Hold comments from everyone except close friends' },
  { value: 'EVERYONE', label: 'Hold every comment for review' },
];

/**
 * The account's comment controls: who may comment, whose comments wait for review, and blocked keywords.
 *
 * Per account rather than per post — the server applies them to everything the account writes — and the form
 * says so. After a save the server's normalised answer (lower-cased, de-duplicated keywords) replaces what was
 * typed, so what is on screen is what is stored.
 */
export function CommentControlsForm({ controls }: { controls: CommentControls }) {
  const [state, action, pending] = useActionState<ControlsState, FormData>(
    updateCommentControls,
    {},
  );
  const current = state.saved ?? controls;

  return (
    <form
      action={action}
      className="nx-card space-y-16 p-16"
      aria-describedby="controls-scope"
      key={current.blockedKeywords.join('\n') + current.whoCanComment + current.holdForReviewFrom}
    >
      <p id="controls-scope" className="text-sm text-text-muted">
        These apply to every post you write, including posts you publish as a page.
      </p>

      {state.error ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {state.error}
        </p>
      ) : null}
      {state.saved ? (
        <p role="status" className="text-sm text-success">
          Saved.
        </p>
      ) : null}

      <div className="grid gap-16 sm:grid-cols-2">
        <div>
          <label htmlFor="whoCanComment" className="nx-label">
            Who can comment
          </label>
          <select
            id="whoCanComment"
            name="whoCanComment"
            className="nx-input"
            defaultValue={current.whoCanComment}
          >
            {WHO_CAN_COMMENT.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="holdForReviewFrom" className="nx-label">
            Review before they appear
          </label>
          <select
            id="holdForReviewFrom"
            name="holdForReviewFrom"
            className="nx-input"
            defaultValue={current.holdForReviewFrom}
          >
            {HOLD_FROM.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div>
        <label htmlFor="blockedKeywords" className="nx-label">
          Hold comments containing
        </label>
        <textarea
          id="blockedKeywords"
          name="blockedKeywords"
          rows={4}
          className="nx-input resize-y"
          aria-describedby="blockedKeywords-hint"
          defaultValue={current.blockedKeywords.join('\n')}
        />
        <p id="blockedKeywords-hint" className="mt-4 text-xs text-text-subtle">
          One word or phrase per line. Matching ignores case and finds the text anywhere in a
          comment. A matching comment is held for you to review, not deleted.
        </p>
      </div>

      <div className="flex justify-end">
        <button type="submit" className="nx-btn-primary" disabled={pending}>
          {pending ? 'Saving…' : 'Save comment settings'}
        </button>
      </div>
    </form>
  );
}
