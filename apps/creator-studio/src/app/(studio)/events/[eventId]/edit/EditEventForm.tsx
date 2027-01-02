'use client';
import { useRef, useState } from 'react';
import Link from 'next/link';
import { readEditableEvent, updateEventText, type EditResult, type EditRead } from './actions';
import { textPatch, type EventSnapshot, type EventText } from './receipt';
export function EditEventForm({ initial }: { initial: EventSnapshot }) {
  const [draft, setDraft] = useState<EventText>({
    title: initial.title,
    description: initial.description,
  });
  const [result, setResult] = useState<EditResult>({});
  const [review, setReview] = useState<EditRead | null>(null);
  const [busy, setBusy] = useState(false);
  const gate = useRef(false),
    locked = useRef(false);
  const frozen = busy || Boolean(result.check) || Boolean(result.saved);
  const patch = textPatch(initial, draft);
  async function save() {
    if (gate.current || locked.current || frozen || !patch || Object.keys(patch).length === 0)
      return;
    gate.current = true;
    setBusy(true);
    try {
      const next = await updateEventText(initial, draft);
      if (next.check || next.saved) locked.current = true;
      setResult(next);
    } catch {
      locked.current = true;
      setResult({
        check: true,
        error:
          'Save could not be confirmed. Review the current event before making another change. Do not resubmit this draft.',
      });
    } finally {
      gate.current = false;
      setBusy(false);
    }
  }
  async function check() {
    if (gate.current || !result.check) return;
    gate.current = true;
    setBusy(true);
    setReview(null);
    try {
      setReview(await readEditableEvent(initial.id, initial.owner));
    } catch {
      setReview({ status: 'unavailable' });
    } finally {
      gate.current = false;
      setBusy(false);
    }
  }
  if (result.saved)
    return (
      <section className="nx-card space-y-12 p-24">
        <p role="status" className="text-success">
          Event text saved and independently confirmed.
        </p>
        <p className="break-words">{result.saved.title.trim() || 'Event'}</p>
        <Link href="/events" prefetch={false} className="nx-btn-primary">
          View hosted events
        </Link>
      </section>
    );
  return (
    <form
      noValidate
      className="nx-card space-y-16 p-24"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <p className="text-sm text-text-muted">
        Only title and description can change here. Timing, visibility and venue are not editable.
        The event is checked again before saving; concurrent edits may still occur.
      </p>
      <dl className="space-y-4 text-sm">
        <dt>Start (UTC)</dt>
        <dd>{initial.startsAt.slice(0, 19).replace('T', ' ')} UTC</dd>
        <dt>End (UTC)</dt>
        <dd>
          {initial.endsAt
            ? initial.endsAt.slice(0, 19).replace('T', ' ') + ' UTC'
            : 'Not specified'}
        </dd>
        <dt>Visibility</dt>
        <dd>
          {initial.visibility === 'PRIVATE'
            ? 'Invitees only'
            : initial.visibility.replaceAll('_', ' ').toLowerCase()}
        </dd>
        <dt>Place</dt>
        <dd className="break-words">{initial.locationName || 'Not specified'}</dd>
      </dl>
      {result.error ? (
        <p role="alert" className="text-danger">
          {result.error}
        </p>
      ) : null}
      <fieldset disabled={frozen} className="space-y-16">
        <div>
          <label htmlFor="title" className="nx-label">
            Event title
          </label>
          <input
            id="title"
            className="nx-input"
            required
            maxLength={160}
            value={draft.title}
            onChange={(e) => {
              setDraft({ ...draft, title: e.target.value });
              setResult({});
            }}
          />
        </div>
        <div>
          <label htmlFor="description" className="nx-label">
            Description (optional)
          </label>
          <textarea
            id="description"
            className="nx-input"
            maxLength={5000}
            value={draft.description}
            onChange={(e) => {
              setDraft({ ...draft, description: e.target.value });
              setResult({});
            }}
          />
        </div>
        <button
          type="submit"
          className="nx-btn-primary"
          disabled={!patch || Object.keys(patch).length === 0}
        >
          {busy ? 'Saving…' : 'Save event text'}
        </button>
      </fieldset>
      {result.check ? (
        <section className="space-y-8">
          <button
            type="button"
            className="nx-btn-secondary"
            disabled={busy}
            onClick={() => void check()}
          >
            Review current event
          </button>
          {review?.status === 'ready' ? (
            <>
              <h2 className="font-semibold">Current event text (read only)</h2>
              <p className="break-words">{review.event.title.trim() || 'Event'}</p>
              <p className="whitespace-pre-wrap break-words">
                {review.event.description || 'No description'}
              </p>
              <Link href="/events" prefetch={false} className="nx-btn-secondary">
                Return to hosted events
              </Link>
            </>
          ) : review ? (
            <p role="alert">The current event is unavailable. The draft remains locked.</p>
          ) : null}
        </section>
      ) : null}
    </form>
  );
}
