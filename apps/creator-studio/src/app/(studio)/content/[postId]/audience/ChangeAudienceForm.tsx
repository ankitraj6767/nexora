'use client';
import { useRef, useState } from 'react';
import Link from 'next/link';
import {
  readAudiencePost,
  changeAudience,
  type AudienceRead,
  type AudienceResult,
} from './actions';
import {
  AUDIENCES,
  AUDIENCE_LABEL,
  validAudience,
  type AudiencePost,
  type StandaloneAudience,
} from './receipt';
export function ChangeAudienceForm({ initial }: { initial: AudiencePost }) {
  const [selected, setSelected] = useState<StandaloneAudience | ''>('');
  const [reviewIntent, setReviewIntent] = useState(false);
  const [result, setResult] = useState<AudienceResult>({}),
    [busy, setBusy] = useState(false);
  const [review, setReview] = useState<AudienceRead | null>(null);
  const gate = useRef(false),
    locked = useRef(false);
  const frozen = busy || Boolean(result.check) || Boolean(result.saved);
  async function submit() {
    if (
      gate.current ||
      locked.current ||
      frozen ||
      !reviewIntent ||
      !validAudience(selected) ||
      selected === initial.audience
    )
      return;
    gate.current = true;
    setBusy(true);
    try {
      const next = await changeAudience(initial, selected);
      if (next.saved || next.check) locked.current = true;
      setResult(next);
    } catch {
      locked.current = true;
      setResult({
        check: true,
        error:
          'Audience change could not be confirmed. Review the current post. Do not resubmit this draft.',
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
      setReview(await readAudiencePost(initial.id, initial.owner));
    } catch {
      setReview({ status: 'unavailable' });
    } finally {
      gate.current = false;
      setBusy(false);
    }
  }
  if (result.saved)
    return (
      <section className="nx-card space-y-8 p-16">
        <p role="status" className="text-success">
          {result.saved.audience === initial.audience
            ? 'Current audience independently confirmed.'
            : 'Audience change independently confirmed.'}
        </p>
        <p>
          Effective audience: <strong>{AUDIENCE_LABEL[result.saved.audience]}</strong>
        </p>
        {result.saved.audience !== selected ? (
          <p className="text-sm text-text-muted">
            The server applied a narrower audience than requested under the current account
            visibility ceiling.
          </p>
        ) : null}
        <Link href="/content/published" prefetch={false} className="nx-btn-secondary">
          View published posts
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
      <p>
        Current audience: <strong>{AUDIENCE_LABEL[initial.audience]}</strong>
      </p>
      <p className="whitespace-pre-wrap break-words">
        {initial.body === null || initial.body === '' ? 'Post without text' : initial.body}
      </p>
      <p className="text-sm text-text-muted">
        Returned attachments: {initial.mediaIds.length}. This editor changes only the audience, not
        the content. The server checks the reviewed current audience and applies your account
        visibility ceiling and existing visibility rules.
      </p>
      {result.error ? (
        <p role="alert" className="text-danger">
          {result.error}
        </p>
      ) : null}
      <fieldset disabled={frozen} className="space-y-8">
        <label htmlFor="audience" className="nx-label">
          Requested audience
        </label>
        <select
          id="audience"
          className="nx-input"
          value={selected}
          onChange={(e) => {
            setSelected(validAudience(e.target.value) ? e.target.value : '');
            setReviewIntent(false);
            setResult({});
          }}
          required
        >
          <option value="">Choose audience</option>
          {AUDIENCES.map((value) => (
            <option key={value} value={value} disabled={value === initial.audience}>
              {AUDIENCE_LABEL[value]}
            </option>
          ))}
        </select>
        {selected && selected !== initial.audience ? (
          <label className="flex items-start gap-8 text-sm">
            <input
              type="checkbox"
              id="review"
              checked={reviewIntent}
              onChange={(e) => setReviewIntent(e.target.checked)}
            />
            <span>
              I reviewed this post and request {AUDIENCE_LABEL[selected]} as its audience. The
              effective audience may be narrower.
            </span>
          </label>
        ) : null}
        <button
          type="submit"
          disabled={!selected || selected === initial.audience || !reviewIntent}
          className="nx-btn-primary"
        >
          {busy ? 'Saving…' : 'Confirm audience change'}
        </button>
      </fieldset>
      {result.check ? (
        <section className="space-y-8">
          <button
            type="button"
            disabled={busy}
            onClick={() => void check()}
            className="nx-btn-secondary"
          >
            Review current post
          </button>
          {review?.status === 'ready' ? (
            <>
              <p>Current audience: {AUDIENCE_LABEL[review.post.audience]}</p>
              <p className="whitespace-pre-wrap break-words">
                {review.post.body === null || review.post.body === ''
                  ? 'Post without text'
                  : review.post.body}
              </p>
              <p className="text-sm text-text-muted">
                This read does not confirm the original request.
              </p>
              <Link href="/content/published" prefetch={false} className="nx-btn-secondary">
                Return to published posts
              </Link>
            </>
          ) : review ? (
            <p role="alert">The current post could not be confirmed. The draft remains locked.</p>
          ) : null}
        </section>
      ) : null}
    </form>
  );
}
