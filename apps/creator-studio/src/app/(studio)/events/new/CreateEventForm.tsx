'use client';
import { useRef, useState } from 'react';
import Link from 'next/link';
import { VISIBILITIES, createBody, type EventDraft } from '../event-receipt';
import { createPersonalEvent, checkEventOwner, type EventCreationResult } from './actions';
const initial: EventDraft = {
  title: '',
  description: '',
  visibility: '',
  startsAt: '',
  endsAt: '',
  locationName: '',
};
const LABELS = {
  PUBLIC: 'Public',
  FOLLOWERS: 'Followers',
  FRIENDS: 'Friends',
  CLOSE_FRIENDS: 'Close friends',
  PRIVATE: 'Invitees only',
};
const fieldList = [
  ['title', 'Event title', 160, 'text'],
  ['description', 'Description (optional)', 5000, 'textarea'],
  ['startsAt', 'Start date and time (UTC)', undefined, 'datetime-local'],
  ['endsAt', 'End date and time (UTC, optional)', undefined, 'datetime-local'],
  ['locationName', 'Place name (optional)', 200, 'text'],
] as const;
export function CreateEventForm({ owner }: { owner: string }) {
  const [draft, setDraft] = useState(initial),
    [state, setState] = useState<EventCreationResult>({}),
    [pending, setPending] = useState(false);
  const [reviewed, setReviewed] = useState(false),
    [reviewFailed, setReviewFailed] = useState(false);
  const gate = useRef(false),
    locked = useRef(false);
  const frozen = pending || Boolean(state.check) || Boolean(state.saved);
  async function submit() {
    if (gate.current || locked.current || frozen) return;
    if (!createBody(draft)) {
      setState({ error: 'Enter a valid title, explicit visibility and UTC timing.' });
      return;
    }
    gate.current = true;
    setPending(true);
    try {
      const result = await createPersonalEvent(owner, draft);
      if (result.saved || result.check) locked.current = true;
      setState(result);
    } catch {
      locked.current = true;
      setState({
        check: true,
        error:
          'Event creation could not be confirmed. Review your current events before starting another. Do not submit this draft again.',
      });
    } finally {
      gate.current = false;
      setPending(false);
    }
  }
  async function review() {
    if (gate.current || !state.check) return;
    gate.current = true;
    setPending(true);
    setReviewed(false);
    setReviewFailed(false);
    try {
      const confirmed = await checkEventOwner(owner);
      setReviewed(confirmed);
      setReviewFailed(!confirmed);
    } catch {
      setReviewFailed(true);
    } finally {
      gate.current = false;
      setPending(false);
    }
  }
  if (state.saved)
    return (
      <section className="nx-card space-y-12 p-24">
        <p role="status" className="text-success">
          Event created.{' '}
          {state.saved.state === 'SCHEDULED' ? 'Scheduled.' : 'Already completed when confirmed.'}
        </p>
        <p className="break-words">{state.saved.title.trim() ? state.saved.title : 'Event'}</p>
        <p>
          <time dateTime={state.saved.startsAt}>
            {state.saved.startsAt.slice(0, 16).replace('T', ' ')} UTC
          </time>
        </p>
        <Link href="/events" prefetch={false} className="nx-btn-primary">
          View hosted events
        </Link>
      </section>
    );
  return (
    <form
      noValidate
      className="nx-card space-y-16 p-24"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {state.error ? (
        <p role="alert" className="rounded-md bg-danger-subtle p-8 text-danger">
          {state.error}
        </p>
      ) : null}
      <fieldset disabled={frozen} className="space-y-16">
        {fieldList.map(([field, label, max, type]) => {
          const error = state.fieldErrors?.[field];
          const common = {
            id: field,
            name: field,
            value: draft[field],
            maxLength: max,
            className: 'nx-input',
            required: field === 'title' || field === 'startsAt',
            'aria-invalid': error ? true : undefined,
            'aria-describedby': error ? `${field}-error` : undefined,
            onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
              setDraft({ ...draft, [field]: event.target.value });
              setState({});
            },
          };
          return (
            <div key={field}>
              <label htmlFor={field} className="nx-label">
                {label}
              </label>
              {type === 'textarea' ? (
                <textarea {...common} rows={4} />
              ) : (
                <input {...common} type={type} step={type === 'datetime-local' ? 60 : undefined} />
              )}
              {error ? (
                <p id={`${field}-error`} className="text-xs text-danger">
                  {error}
                </p>
              ) : null}
            </div>
          );
        })}
        <p className="text-xs text-text-subtle">
          Enter a future start time in UTC (up to two years ahead). An optional end must be after
          the start. The server confirms timing. Use a general place name; do not include a private
          address.
        </p>
        <div>
          <label htmlFor="visibility" className="nx-label">
            Visibility
          </label>
          <select
            id="visibility"
            name="visibility"
            required
            value={draft.visibility}
            className="nx-input"
            onChange={(event) => {
              setDraft({
                ...draft,
                visibility: VISIBILITIES.find((v) => v === event.target.value) ?? '',
              });
              setState({});
            }}
          >
            <option value="">Choose visibility</option>
            {VISIBILITIES.map((v) => (
              <option key={v} value={v}>
                {LABELS[v]}
              </option>
            ))}
          </select>
          <p className="text-xs text-text-subtle">
            Visibility is applied by the server together with current account and audience settings.
            Invitees-only does not send invitations.
          </p>
        </div>
        <p className="text-sm text-text-muted">
          This form creates a personal, offline event. You are its host and first attendee. No
          invitations, online link, cover, community or Page are added.
        </p>
      </fieldset>
      {state.check ? (
        <div className="space-y-8">
          <button
            type="button"
            disabled={pending}
            className="nx-btn-secondary"
            onClick={() => void review()}
          >
            Confirm current account for review
          </button>
          {reviewed ? (
            <>
              <p className="text-sm text-text-muted">
                Review your current hosted events. The list cannot confirm this original request.
              </p>
              <Link
                href="/events"
                prefetch={false}
                target="_blank"
                rel="noopener noreferrer"
                className="nx-btn-secondary"
              >
                Review hosted events
              </Link>
            </>
          ) : (
            <p className="text-sm text-text-muted">
              {reviewFailed
                ? 'The original account could not be confirmed. Your draft is retained.'
                : 'Your draft is retained. Confirm the original account to review the list.'}
            </p>
          )}
        </div>
      ) : (
        <button type="submit" disabled={pending} className="nx-btn-primary">
          {pending ? 'Creating…' : 'Create event'}
        </button>
      )}
    </form>
  );
}
