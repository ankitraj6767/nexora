'use client';

import { useRef, useState } from 'react';
import { updateCommentControls, readCommentControls } from './actions';
import { normalizedKeywords, privacyLevel, sameControls } from './comment-settings-receipt';
import type { CommentControls, PrivacyLevel } from '@/lib/types';
import { commentReviewOptions } from '@/lib/comment-review-options';

const WHO_CAN_COMMENT: { value: PrivacyLevel; label: string }[] = [
  { value: 'EVERYONE', label: 'Everyone' },
  { value: 'FOLLOWERS', label: 'People who follow you' },
  { value: 'FRIENDS', label: 'Friends' },
  { value: 'FRIENDS_OF_FRIENDS', label: 'Friends and their friends' },
  { value: 'CLOSE_FRIENDS', label: 'Close friends' },
  { value: 'NO_ONE', label: 'No one' },
];

/**
 * The account's comment controls: who may comment, whose comments wait for review, and blocked keywords.
 *
 * Per account rather than per post — the server applies them to everything the account writes — and the form
 * says so. After a save the server's normalised answer (lower-cased, de-duplicated keywords) replaces what was
 * typed, so what is on screen is what is stored.
 */
export function CommentControlsForm({ controls }: { controls: CommentControls }) {
  const [current, setCurrent] = useState(controls);
  const [who, setWho] = useState(controls.whoCanComment);
  const [hold, setHold] = useState(controls.holdForReviewFrom);
  const [keywords, setKeywords] = useState(controls.blockedKeywords.join('\n'));
  const [pending, setPending] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const gate = useRef(false);
  function accepted(value: CommentControls) {
    setCurrent(value);
    setWho(value.whoCanComment);
    setHold(value.holdForReviewFrom);
    setKeywords(value.blockedKeywords.join('\n'));
    setSaved(true);
    setUncertain(false);
    setError(null);
  }
  async function save() {
    if (gate.current || uncertain) return;
    gate.current = true;
    setPending(true);
    setSaved(false);
    setError(null);
    const data = new FormData();
    data.set('whoCanComment', who);
    data.set('holdForReviewFrom', hold);
    data.set('blockedKeywords', keywords);
    try {
      const result = await updateCommentControls({}, data);
      if (result.saved) accepted(result.saved);
      else {
        setError(result.error ?? 'The settings change could not be confirmed.');
        setUncertain(Boolean(result.check));
      }
    } catch {
      setError(
        'The settings change could not be confirmed. Check current settings before retrying.',
      );
      setUncertain(true);
    } finally {
      gate.current = false;
      setPending(false);
    }
  }
  async function check() {
    if (gate.current || !uncertain) return;
    gate.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await readCommentControls();
      if (result.saved) {
        if (
          sameControls(result.saved, {
            whoCanComment: who,
            holdForReviewFrom: hold,
            blockedKeywords: normalizedKeywords(keywords),
          })
        )
          accepted(result.saved);
        else {
          setCurrent(result.saved);
          setUncertain(false);
          setError(
            'Current settings differ from your draft. Your choices are retained; review before saving again.',
          );
        }
      } else setError(result.error ?? 'Current settings could not be confirmed.');
    } catch {
      setError('Current settings could not be confirmed. Check again before retrying.');
    } finally {
      gate.current = false;
      setPending(false);
    }
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      className="nx-card space-y-16 p-16"
      aria-describedby="controls-scope"
    >
      <p id="controls-scope" className="text-sm text-text-muted">
        These apply to every post you write, including posts you publish as a page.
      </p>

      {error ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {error}
        </p>
      ) : null}
      {saved ? (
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
            value={who}
            disabled={pending || uncertain}
            onChange={(event) => {
              if (privacyLevel(event.target.value)) setWho(event.target.value);
              setSaved(false);
            }}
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
            aria-describedby="review-audience-hint"
            className="nx-input"
            value={hold}
            disabled={pending || uncertain}
            onChange={(event) => {
              if (privacyLevel(event.target.value)) setHold(event.target.value);
              setSaved(false);
            }}
          >
            {commentReviewOptions(
              current.holdForReviewFrom === 'EVERYONE' || hold === 'EVERYONE' ? 'EVERYONE' : hold,
            ).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <p id="review-audience-hint" className="mt-4 text-xs text-text-subtle">
            Matching keywords, restrictions and interaction limits can still hold comments.
          </p>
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
          value={keywords}
          disabled={pending || uncertain}
          onChange={(event) => {
            setKeywords(event.target.value);
            setSaved(false);
          }}
        />
        <p id="blockedKeywords-hint" className="mt-4 text-xs text-text-subtle">
          Up to 100 distinct words or phrases, one per line. Matching ignores case and finds the
          text anywhere in a comment. A matching comment is held for you to review, not deleted.
        </p>
      </div>

      <div className="flex justify-end">
        {uncertain ? (
          <button type="button" className="nx-btn-secondary" disabled={pending} onClick={check}>
            Check current settings
          </button>
        ) : (
          <button type="submit" className="nx-btn-primary" disabled={pending}>
            {pending ? 'Saving…' : 'Save comment settings'}
          </button>
        )}
      </div>
    </form>
  );
}
