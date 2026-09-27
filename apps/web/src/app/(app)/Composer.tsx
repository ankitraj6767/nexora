'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { createPost, type ActionResult } from './actions';
import { AttachmentTray } from './AttachmentTray';
import { useAttachments } from './useAttachments';
import { ACCEPTED_IMAGE_TYPES, ACCEPTED_VIDEO_TYPES } from '@/lib/upload-client';

/**
 * The post composer: text, up to ten photos with descriptions, and an audience.
 *
 * Photos upload directly to object storage the moment they are chosen (brief §11 — never through this
 * server), with progress, cancel and retry. Posting waits for uploads to finish rather than racing them: a
 * post published with a half-uploaded photo would silently drop it.
 *
 * The draft text is kept in `sessionStorage`, so a reload or an accidental navigation does not lose what
 * somebody wrote. Session rather than local storage deliberately: it goes when the browser does, which is
 * the right lifetime for unpublished words on what may be a shared computer.
 *
 * A single video can be posted instead of photos when the API reports a transcoder (`allowVideo`); it uploads
 * the same way and is transcoded after posting, so the post shows "Processing video…" for a minute or so.
 * Not here: polls and location (no composer surface yet).
 */

const MAX_CHARS = 5000;
/** Mirrors `nexora.limits.media-per-post-max`. */
const MAX_PHOTOS = 10;
/** Show the counter only when it starts to matter, so it is not permanent clutter. */
const COUNTER_THRESHOLD = 0.8;
const DRAFT_KEY = 'nx_composer_draft';

const AUDIENCES = [
  { value: 'PUBLIC', label: 'Public' },
  { value: 'FOLLOWERS', label: 'Followers' },
  { value: 'FRIENDS', label: 'Friends' },
  { value: 'CLOSE_FRIENDS', label: 'Close friends' },
  { value: 'PRIVATE', label: 'Only me' },
] as const;

function PostButton({ disabled, waiting }: { disabled: boolean; waiting: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className="nx-btn-primary px-20" disabled={pending || disabled}>
      <span aria-live="polite">{pending ? 'Posting…' : waiting ? 'Uploading…' : 'Post'}</span>
    </button>
  );
}

export function Composer({ allowVideo = false }: { allowVideo?: boolean }) {
  const [state, formAction] = useActionState<ActionResult, FormData>(createPost, { ok: true });
  const [text, setText] = useState('');
  const [pickerErrors, setPickerErrors] = useState<string[]>([]);
  const formRef = useRef<HTMLFormElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const attachments = useAttachments(MAX_PHOTOS, { allowVideo });
  const { clear } = attachments;
  const firstRender = useRef(true);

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
      formRef.current?.reset();
    }
  }, [state, clear]);

  const remaining = MAX_CHARS - Array.from(text).length;
  const over = remaining < 0;
  const showCounter = Array.from(text).length >= MAX_CHARS * COUNTER_THRESHOLD;
  const hasContent = text.trim() !== '' || attachments.ready.length > 0;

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
        className="nx-input resize-y border-0 bg-transparent px-0 focus-visible:shadow-none"
        aria-describedby="composer-help"
      />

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
              attachments.items.length >= MAX_PHOTOS || attachments.items.some((item) => item.video)
            }
          >
            {allowVideo ? 'Add photos or a video' : 'Add photos'}
          </button>
          <label htmlFor="composer-audience" className="text-xs text-text-muted">
            Who can see this
          </label>
          <select
            id="composer-audience"
            name="audience"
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
          <PostButton
            disabled={!hasContent || over || attachments.busy || attachments.failed}
            waiting={attachments.busy}
          />
        </div>
      </div>

      <p id="composer-help" className="sr-only">
        Posts up to {MAX_CHARS} characters, with up to {MAX_PHOTOS} JPEG or PNG photos
        {allowVideo ? ', or one video' : ''}. Mentions with an at sign are linked when the person
        allows it.
      </p>
      {attachments.failed ? (
        <p className="mt-8 text-xs text-text-muted">
          Retry or remove the photo that failed before posting.
        </p>
      ) : null}
    </form>
  );
}
