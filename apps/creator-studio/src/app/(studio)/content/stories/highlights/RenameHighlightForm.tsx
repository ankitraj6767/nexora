'use client';
import { useRef, useState } from 'react';
import Link from 'next/link';
import { renameHighlight, readOwnHighlights, type RenameResult } from './actions';
import { renameTitle, type Highlight } from './receipt';
export function RenameHighlightForm({ initial }: { initial: Highlight }) {
  const [draft, setDraft] = useState(initial.title),
    [result, setResult] = useState<RenameResult>({}),
    [busy, setBusy] = useState(false);
  const [review, setReview] = useState<Highlight | null>(null),
    [reviewFailed, setReviewFailed] = useState(false);
  const gate = useRef(false),
    locked = useRef(false);
  const frozen = busy || Boolean(result.check) || Boolean(result.saved),
    title = renameTitle(draft);
  async function submit() {
    if (gate.current || locked.current || frozen || title === null || title === initial.title)
      return;
    gate.current = true;
    setBusy(true);
    try {
      const next = await renameHighlight(initial, draft);
      if (next.saved || next.check) locked.current = true;
      setResult(next);
    } catch {
      locked.current = true;
      setResult({
        check: true,
        error: 'Save could not be confirmed. Review the current list. Do not resubmit this draft.',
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
    setReviewFailed(false);
    try {
      const current = await readOwnHighlights(initial.owner);
      const row =
        current.status === 'ready' ? current.items.find((v) => v.id === initial.id) : undefined;
      setReview(row ?? null);
      setReviewFailed(!row);
    } catch {
      setReviewFailed(true);
    } finally {
      gate.current = false;
      setBusy(false);
    }
  }
  if (result.saved)
    return (
      <section className="nx-card space-y-8 p-16">
        <p role="status" className="text-success">
          Highlight name saved and independently confirmed.
        </p>
        <p className="break-words">{result.saved.title.trim() || 'Highlight'}</p>
        <Link href="/content/stories/highlights" prefetch={false} className="nx-btn-secondary">
          View highlights
        </Link>
      </section>
    );
  return (
    <form
      noValidate
      className="nx-card space-y-12 p-16"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h2 className="font-semibold">Rename highlight</h2>
      <p className="text-sm text-text-muted">
        This changes only its name, not its audience, cover, story membership or order. The current
        highlight is checked before saving; concurrent edits may still occur.
      </p>
      {result.error ? (
        <p role="alert" className="text-danger">
          {result.error}
        </p>
      ) : null}
      <fieldset disabled={frozen} className="space-y-8">
        <label htmlFor="title" className="nx-label">
          Highlight name
        </label>
        <input
          id="title"
          className="nx-input"
          value={draft}
          maxLength={40}
          required
          onChange={(e) => {
            setDraft(e.target.value);
            setResult({});
          }}
        />
        <button
          type="submit"
          className="nx-btn-primary"
          disabled={title === null || title === initial.title}
        >
          {busy ? 'Saving…' : 'Save name'}
        </button>
      </fieldset>
      {result.check ? (
        <section className="space-y-8">
          <button
            type="button"
            disabled={busy}
            className="nx-btn-secondary"
            onClick={() => void check()}
          >
            Review current highlight
          </button>
          {review ? (
            <>
              <p>Current name: {review.title.trim() || 'Highlight'}</p>
              <p className="text-sm text-text-muted">
                This read does not confirm the earlier request.
              </p>
              <Link
                href="/content/stories/highlights"
                prefetch={false}
                className="nx-btn-secondary"
              >
                Return to highlights
              </Link>
            </>
          ) : reviewFailed ? (
            <p role="alert">
              The current highlight could not be confirmed. The draft remains locked.
            </p>
          ) : null}
        </section>
      ) : null}
    </form>
  );
}
