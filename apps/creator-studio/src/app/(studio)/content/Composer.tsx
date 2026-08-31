'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { createPost, type ComposerState } from './actions';

const AUDIENCE_OPTIONS: { value: string; label: string }[] = [
  { value: 'PUBLIC', label: 'Public' },
  { value: 'FOLLOWERS', label: 'Followers' },
  { value: 'FRIENDS', label: 'Friends' },
  { value: 'CLOSE_FRIENDS', label: 'Close friends' },
  { value: 'PRIVATE', label: 'Only me' },
];

/**
 * The post composer.
 *
 * A client component because it owns interaction the server cannot: a live character count against the
 * server's real limit, and clearing the textarea on success. The submit itself is a server action, so
 * the access token never reaches the browser — the composer never sees it.
 *
 * The character limit is passed in from `GET /meta/config` rather than hardcoded, so the count is
 * honest about the limit the server will actually enforce.
 */
export function Composer({ maxChars }: { maxChars: number }) {
  const [state, action, pending] = useActionState<ComposerState, FormData>(createPost, {});
  const [body, setBody] = useState('');
  const formRef = useRef<HTMLFormElement>(null);

  // Clear the field once a post is created. Keyed on the returned id so a second identical post is
  // still cleared.
  useEffect(() => {
    if (state.createdId) {
      setBody('');
      formRef.current?.reset();
    }
  }, [state.createdId]);

  const remaining = maxChars - [...body].length;
  const over = remaining < 0;

  return (
    <form ref={formRef} action={action} className="nx-card mb-24 space-y-12 p-16">
      {state.error ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {state.error}
        </p>
      ) : null}
      {state.createdId ? (
        <p
          role="status"
          className="rounded-md bg-success-subtle px-12 py-8 text-sm text-success"
        >
          Posted.
        </p>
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

      <div className="flex flex-wrap items-center gap-12">
        <div>
          <label htmlFor="audience" className="sr-only">
            Audience
          </label>
          <select id="audience" name="audience" className="nx-input w-auto" defaultValue="PUBLIC">
            {AUDIENCE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <button
          type="submit"
          className="nx-btn-primary ml-auto"
          disabled={pending || over || body.trim().length === 0}
        >
          {pending ? 'Posting…' : 'Post'}
        </button>
      </div>
    </form>
  );
}
