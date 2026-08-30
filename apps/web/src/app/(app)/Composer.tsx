'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { createPost, type ActionResult } from './actions';

/**
 * The post composer.
 *
 * Scope is honest about what the backend supports today: text and an audience. Brief §11 also lists
 * an image picker, poll, location, alt text and drafts — none of those are here, because the media
 * pipeline has no signed-URL endpoint and there is no draft table. A disabled paperclip icon would
 * be exactly the fake affordance §69 rules out, so the missing capabilities are simply absent and
 * recorded in TODO.md.
 *
 * The character counter is the one place client state earns its keep: a server round trip to learn
 * you are 40 characters over is a bad experience, and the server re-validates regardless.
 */

const MAX_CHARS = 5000;
/** Show the counter only when it starts to matter, so it is not permanent clutter. */
const COUNTER_THRESHOLD = 0.8;

const AUDIENCES = [
  { value: 'PUBLIC', label: 'Public' },
  { value: 'FOLLOWERS', label: 'Followers' },
  { value: 'FRIENDS', label: 'Friends' },
  { value: 'CLOSE_FRIENDS', label: 'Close friends' },
  { value: 'PRIVATE', label: 'Only me' },
] as const;

function PostButton({ disabled }: { disabled: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className="nx-btn-primary px-20" disabled={pending || disabled}>
      <span aria-live="polite">{pending ? 'Posting…' : 'Post'}</span>
    </button>
  );
}

export function Composer() {
  const [state, formAction] = useActionState<ActionResult, FormData>(createPost, { ok: true });
  const [text, setText] = useState('');
  const formRef = useRef<HTMLFormElement>(null);

  // Clear only on a confirmed success. Clearing on submit would discard the user's words if the
  // request failed — brief §45: do not silently lose user-created content.
  useEffect(() => {
    if (state.ok && state.error === undefined) {
      setText('');
      formRef.current?.reset();
    }
  }, [state]);

  const remaining = MAX_CHARS - Array.from(text).length;
  const over = remaining < 0;
  const showCounter = Array.from(text).length >= MAX_CHARS * COUNTER_THRESHOLD;

  return (
    <form ref={formRef} action={formAction} className="nx-card p-16">
      <label htmlFor="composer-body" className="sr-only">
        What&rsquo;s happening?
      </label>
      <textarea
        id="composer-body"
        name="body"
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder="What's happening?"
        rows={3}
        // No maxLength: it silently truncates a paste, which loses text without telling anyone.
        // Over-length is reported instead, and the button disables.
        className="nx-input resize-y border-0 bg-transparent px-0 focus-visible:shadow-none"
        aria-describedby="composer-help"
      />

      {state.error ? (
        <p role="alert" className="mt-8 text-sm text-danger">
          {state.error}
        </p>
      ) : null}

      <div className="mt-12 flex flex-wrap items-center justify-between gap-8 border-t border-border pt-12">
        <div className="flex items-center gap-8">
          <label htmlFor="composer-audience" className="text-xs text-text-muted">
            Who can see this
          </label>
          <select
            id="composer-audience"
            name="audience"
            // FOLLOWERS, matching the server's DEFAULT_POST_AUDIENCE. A new user's first post
            // should not reach strangers before they have understood the selector.
            defaultValue="FOLLOWERS"
            className="nx-input w-auto py-4 text-sm"
          >
            {AUDIENCES.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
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
          <PostButton disabled={text.trim() === '' || over} />
        </div>
      </div>

      <p id="composer-help" className="sr-only">
        Plain text posts up to {MAX_CHARS} characters. Mentions with an at sign are linked when the
        person allows it.
      </p>
    </form>
  );
}
