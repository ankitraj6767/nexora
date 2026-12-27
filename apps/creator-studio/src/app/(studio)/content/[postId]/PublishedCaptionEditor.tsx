'use client';
import { useEffect, useRef, useState } from 'react';
import { editPublishedCaption, readPublishedCaption } from './published-caption-actions';
import {
  normalizedCaption,
  samePublishedContext,
  samePublishedSnapshot,
  type PublishedCaption,
} from './published-caption-receipt';

export function PublishedCaptionEditor({ initial }: { initial: PublishedCaption }) {
  const [base, setBase] = useState(initial),
    [draft, setDraft] = useState(initial.body),
    [open, setOpen] = useState(false),
    [pending, setPending] = useState(false),
    [uncertain, setUncertain] = useState(false),
    [message, setMessage] = useState<string | null>(null),
    [error, setError] = useState<string | null>(null);
  const gate = useRef(false),
    active = useRef(true),
    reviewGate = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  function saved(snapshot: PublishedCaption, note: string) {
    setBase(snapshot);
    setDraft(snapshot.body);
    reviewGate.current = false;
    setUncertain(false);
    setOpen(false);
    setMessage(note);
  }
  async function save() {
    if (
      !active.current ||
      gate.current ||
      reviewGate.current ||
      uncertain ||
      !base.editable ||
      !normalizedCaption(draft, base.maxChars)
    )
      return;
    gate.current = true;
    setPending(true);
    setError(null);
    setMessage(null);
    try {
      const result = await editPublishedCaption(base, draft);
      if (!active.current) return;
      if (result.snapshot) saved(result.snapshot, 'Caption saved.');
      else {
        setError(result.error ?? 'The caption could not be confirmed.');
        reviewGate.current = Boolean(result.check);
        setUncertain(reviewGate.current);
      }
    } catch {
      if (active.current) {
        setError(
          'The caption change could not be confirmed. Check the current caption before trying again.',
        );
        reviewGate.current = true;
        setUncertain(true);
      }
    } finally {
      gate.current = false;
      if (active.current) setPending(false);
    }
  }
  async function check() {
    if (!active.current || gate.current || !reviewGate.current || !uncertain) return;
    gate.current = true;
    setPending(true);
    setError(null);
    setMessage(null);
    try {
      const result = await readPublishedCaption(base.postId);
      if (!active.current) return;
      const latest = result.snapshot;
      if (!latest || !samePublishedContext(base, latest)) {
        setError(
          'The post or its settings changed. Your draft is retained; open the current post before editing again.',
        );
      } else if (latest.body === normalizedCaption(draft, base.maxChars)) {
        saved(latest, 'The current caption matches your draft.');
      } else if (samePublishedSnapshot(base, latest) && latest.editable) {
        setBase(latest);
        reviewGate.current = false;
        setUncertain(false);
        setError(
          'The previous caption is still current. Your draft is retained; you may explicitly save again.',
        );
      } else {
        setError(
          latest.editable
            ? 'A different caption is now saved. Your draft is retained; open the current post before editing again.'
            : 'The edit window has closed. Your draft is retained.',
        );
      }
    } catch {
      if (active.current)
        setError('The caption could not be read. Check again before trying to save.');
    } finally {
      gate.current = false;
      if (active.current) setPending(false);
    }
  }
  return (
    <section aria-label="Published caption" className="space-y-8">
      <p className="whitespace-pre-wrap break-words text-base text-text">
        {base.body || <span className="text-text-subtle">(no caption)</span>}
      </p>
      {base.editedAt ? <p className="text-xs text-text-muted">Edited</p> : null}
      {!open && base.editable ? (
        <button
          type="button"
          className="nx-btn-secondary text-xs"
          onClick={() => {
            setOpen(true);
            setMessage(null);
          }}
        >
          Edit caption
        </button>
      ) : null}
      {open ? (
        <>
          <label className="nx-label">
            Published caption
            <textarea
              className="nx-input"
              value={draft}
              maxLength={5000}
              rows={4}
              disabled={pending || uncertain}
              onChange={(event) => setDraft(event.target.value)}
            />
          </label>
          <p className="text-xs text-text-subtle">
            Only the caption changes. We check the current post before saving; the server enforces
            the edit window. {base.maxChars - [...draft].length} characters left.
          </p>
          {!uncertain ? (
            <button
              type="button"
              className="nx-btn-primary"
              disabled={
                pending ||
                !base.editable ||
                !normalizedCaption(draft, base.maxChars) ||
                normalizedCaption(draft, base.maxChars) === base.body
              }
              onClick={save}
            >
              Save caption
            </button>
          ) : null}
          {!uncertain ? (
            <button
              type="button"
              className="nx-btn-ghost"
              disabled={pending}
              onClick={() => {
                setDraft(base.body);
                setOpen(false);
                setError(null);
              }}
            >
              Cancel edit
            </button>
          ) : null}
        </>
      ) : null}
      {pending ? (
        <p role="status" className="text-sm">
          Checking caption…
        </p>
      ) : null}
      {message ? (
        <p role="status" className="text-sm text-success">
          {message}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {uncertain ? (
        <div className="flex gap-8">
          <button type="button" className="nx-btn-secondary" disabled={pending} onClick={check}>
            Check current caption
          </button>
          <a
            href={'/content/' + encodeURIComponent(base.postId)}
            target="_blank"
            rel="noopener noreferrer"
            className="nx-btn-secondary"
          >
            Open current post
          </a>
        </div>
      ) : null}
    </section>
  );
}
