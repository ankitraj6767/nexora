'use client';
import { useRef, useState } from 'react';
import Link from 'next/link';
import { AUDIENCES, storyBody, type StoryDraft } from './receipt';
import { publishTextStory, checkStoryOwner, type StoryResult } from './actions';
const LABELS = {
  PUBLIC: 'Public',
  FOLLOWERS: 'Followers',
  FRIENDS: 'Friends',
  CLOSE_FRIENDS: 'Close friends',
};
const UTC = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
export function CreateTextStoryForm({ owner }: { owner: string }) {
  const [draft, setDraft] = useState<StoryDraft>({ textBody: '', audience: '' });
  const [result, setResult] = useState<StoryResult>({});
  const [busy, setBusy] = useState(false),
    [reviewed, setReviewed] = useState(false),
    [reviewFailed, setReviewFailed] = useState(false);
  const gate = useRef(false),
    locked = useRef(false);
  const frozen = busy || Boolean(result.check) || Boolean(result.saved),
    body = storyBody(draft);
  async function submit() {
    if (gate.current || locked.current || frozen || !body) return;
    gate.current = true;
    setBusy(true);
    try {
      const next = await publishTextStory(owner, draft);
      if (next.saved || next.check) locked.current = true;
      setResult(next);
    } catch {
      locked.current = true;
      setResult({
        check: true,
        error:
          'Story publication could not be confirmed. Review your current history before starting another. Do not submit this draft again.',
      });
    } finally {
      gate.current = false;
      setBusy(false);
    }
  }
  async function review() {
    if (gate.current || !result.check) return;
    gate.current = true;
    setBusy(true);
    setReviewed(false);
    setReviewFailed(false);
    try {
      const valid = await checkStoryOwner(owner);
      setReviewed(valid);
      setReviewFailed(!valid);
    } catch {
      setReviewFailed(true);
    } finally {
      gate.current = false;
      setBusy(false);
    }
  }
  if (result.saved)
    return (
      <section className="nx-card space-y-12 p-24">
        <p role="status" className="text-success">
          Story published and independently confirmed.
        </p>
        <p>
          Server expiry:{' '}
          <time dateTime={result.saved.expiresAt}>
            {UTC.format(new Date(result.saved.expiresAt))} UTC
          </time>
        </p>
        <Link href="/content/stories" prefetch={false} className="nx-btn-primary">
          View story history
        </Link>
      </section>
    );
  return (
    <form
      noValidate
      className="nx-card space-y-16 p-24"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {result.error ? (
        <p role="alert" className="text-danger">
          {result.error}
        </p>
      ) : null}
      <fieldset disabled={frozen} className="space-y-16">
        <div>
          <label htmlFor="textBody" className="nx-label">
            Story text
          </label>
          <textarea
            id="textBody"
            name="textBody"
            className="nx-input"
            rows={5}
            required
            maxLength={500}
            value={draft.textBody}
            onChange={(e) => {
              setDraft({ ...draft, textBody: e.target.value });
              setResult({});
            }}
          />
          <p className="text-xs text-text-muted">{draft.textBody.length} / 500 characters</p>
        </div>
        <div>
          <label htmlFor="audience" className="nx-label">
            Audience
          </label>
          <select
            id="audience"
            name="audience"
            className="nx-input"
            required
            value={draft.audience}
            onChange={(e) => {
              setDraft({ ...draft, audience: AUDIENCES.find((a) => a === e.target.value) ?? '' });
              setResult({});
            }}
          >
            <option value="">Choose audience</option>
            {AUDIENCES.map((a) => (
              <option key={a} value={a}>
                {LABELS[a]}
              </option>
            ))}
          </select>
          <p className="text-xs text-text-muted">
            The server applies the selected audience with current account and privacy settings.
          </p>
        </div>
        <p className="text-sm text-text-muted">
          Plain text only. No media, background or mention stickers are attached. The server sets
          the expiry.
        </p>
        <button type="submit" className="nx-btn-primary" disabled={!body}>
          {busy ? 'Publishing…' : 'Publish text story'}
        </button>
      </fieldset>
      {result.check ? (
        <section className="space-y-8">
          <button
            type="button"
            disabled={busy}
            className="nx-btn-secondary"
            onClick={() => void review()}
          >
            Confirm current account for review
          </button>
          {reviewed ? (
            <>
              <p className="text-sm text-text-muted">
                Review your current stories. The history cannot confirm this original request.
              </p>
              <Link
                href="/content/stories"
                prefetch={false}
                target="_blank"
                rel="noopener noreferrer"
                className="nx-btn-secondary"
              >
                Review story history
              </Link>
            </>
          ) : (
            <p className="text-sm text-text-muted">
              {reviewFailed
                ? 'The original account could not be confirmed. The draft remains locked.'
                : 'Your draft is retained. Confirm the original account to review the history.'}
            </p>
          )}
        </section>
      ) : null}
    </form>
  );
}
