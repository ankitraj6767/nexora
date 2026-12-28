'use client';

import { useEffect, useRef, useState } from 'react';
import { editScheduledCaption, readScheduledCaption } from './caption-actions';
import { captionBody, sameCaptionContext, type CaptionSnapshot } from './caption-receipt';

export function ScheduledCaptionEditor({
  ownerId,
  postId,
  onSaved,
  onClose,
}: {
  ownerId: string;
  postId: string;
  onSaved: (body: string) => void;
  onClose: () => void;
}) {
  const [base, setBase] = useState<CaptionSnapshot | null>(null);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState(true);
  const [uncertain, setUncertain] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const gate = useRef(false);
  useEffect(() => {
    let active = true;
    void readScheduledCaption(ownerId, postId)
      .then((result) => {
        if (!active) return;
        if (result.snapshot?.authorId === ownerId && result.snapshot.postId === postId) {
          setBase(result.snapshot);
          setDraft(result.snapshot.body);
        } else setError(result.error ?? 'The caption could not be read.');
      })
      .catch(() => {
        if (active) setError('The caption could not be read.');
      })
      .finally(() => {
        if (active) setPending(false);
      });
    return () => {
      active = false;
    };
  }, [ownerId, postId]);
  function saved(snapshot: CaptionSnapshot) {
    setBase(snapshot);
    setDraft(snapshot.body);
    onSaved(snapshot.body);
    setUncertain(false);
    setMessage('Caption saved. The post is still scheduled.');
  }
  async function save() {
    if (gate.current || !base || uncertain) return;
    gate.current = true;
    setPending(true);
    setError(null);
    setMessage(null);
    try {
      const result = await editScheduledCaption(base, draft);
      if (result.snapshot?.authorId === ownerId && result.snapshot.postId === postId)
        saved(result.snapshot);
      else {
        setError(result.error ?? 'The caption could not be confirmed.');
        setUncertain(Boolean(result.check ?? result.snapshot));
      }
    } catch {
      setError(
        'The caption change could not be confirmed. Check the current caption before trying again.',
      );
      setUncertain(true);
    } finally {
      gate.current = false;
      setPending(false);
    }
  }
  async function check() {
    if (gate.current || !base) return;
    gate.current = true;
    setPending(true);
    setError(null);
    setMessage(null);
    try {
      const result = await readScheduledCaption(ownerId, postId);
      const latest = result.snapshot;
      if (!latest || !sameCaptionContext(base, latest))
        setError(
          'The post or its schedule changed. Refresh the scheduled list before editing again.',
        );
      else if (latest.body === captionBody(draft)) saved(latest);
      else if (latest.body === base.body) {
        setBase(latest);
        setUncertain(false);
        setError(
          'The previous caption is still current. Your draft is retained; you may save it again.',
        );
      } else
        setError(
          'A different caption is now saved. Your draft is retained; refresh the scheduled list before editing again.',
        );
    } catch {
      setError('The caption could not be read. Check again before trying to save.');
    } finally {
      gate.current = false;
      setPending(false);
    }
  }
  return (
    <section aria-label="Edit scheduled caption" className="space-y-8">
      {base && (
        <>
          <label className="nx-label">
            Scheduled caption
            <textarea
              className="nx-input"
              rows={4}
              maxLength={5000}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                setMessage(null);
              }}
              disabled={pending || uncertain}
            />
          </label>
          <p className="text-xs text-text-subtle">
            Keep a nonempty caption. Editing does not publish the post or change its audience, media
            or scheduled time.
          </p>
          {!uncertain && (
            <button
              type="button"
              className="nx-btn-primary"
              disabled={pending || !captionBody(draft) || captionBody(draft) === base.body}
              onClick={save}
            >
              Save caption
            </button>
          )}
        </>
      )}
      {pending && <p role="status">Checking caption…</p>}
      {!pending && message && (
        <p role="status" className="text-success">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      {uncertain && (
        <button type="button" className="nx-btn-secondary" disabled={pending} onClick={check}>
          Check current caption
        </button>
      )}
      <button
        type="button"
        className="nx-btn-ghost"
        disabled={pending || uncertain}
        onClick={onClose}
      >
        {message ? 'Done' : 'Cancel edit'}
      </button>
      {uncertain && (
        <a
          href="/content/scheduled"
          className="nx-btn-secondary"
          target="_blank"
          rel="noopener noreferrer"
        >
          Open fresh scheduled list
        </a>
      )}
    </section>
  );
}
