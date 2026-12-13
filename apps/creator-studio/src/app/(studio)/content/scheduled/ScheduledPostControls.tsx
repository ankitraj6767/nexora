'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { scheduledStatusHref } from './status-copy';
import {
  SCHEDULE_MAX_LEAD_DAYS,
  SCHEDULE_MIN_LEAD_MINUTES,
  localToInstant,
  toLocalInput,
} from '../schedule-copy';
import { deleteScheduled, publishNow, reschedulePost, type ScheduleActionResult } from './actions';

type Confirming = 'publish' | 'delete' | null;

/**
 * Move, publish now, or delete one scheduled post.
 *
 * Publishing now and deleting are both one-way — a published post is dated now and fanned out to
 * followers, a deleted one is gone — so each is a two-step confirmation, the same pattern the content
 * library uses for delete. Moving is reversible (move it again), so it is a plain form submit.
 *
 * The time input is the browser's local time; it is converted to an instant here, because only the
 * browser knows the creator's zone.
 */
export function ScheduledPostControls({
  postId,
  scheduledFor,
}: {
  postId: string;
  scheduledFor: string;
}) {
  const id = useId();
  const [when, setWhen] = useState(() => toLocalInput(new Date(scheduledFor)));
  const [confirming, setConfirming] = useState<Confirming>(null);
  const [result, setResult] = useState<ScheduleActionResult | null>(null);
  const [pending, startTransition] = useTransition();
  const [gone, setGone] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const recoveryRef = useRef<HTMLAnchorElement>(null);

  /*
   * The button that opened the confirmation is replaced by it, so focus would otherwise fall to the body.
   * It moves to Cancel — the safe answer, so a stray Enter press does nothing.
   */
  useEffect(() => {
    if (confirming !== null) {
      cancelRef.current?.focus();
    }
  }, [confirming]);

  const recoveryHref = result?.checkStatus ? scheduledStatusHref(postId) : null;
  useEffect(() => {
    if (recoveryHref) recoveryRef.current?.focus();
  }, [recoveryHref]);

  const now = new Date();
  const min = toLocalInput(new Date(now.getTime() + SCHEDULE_MIN_LEAD_MINUTES * 60_000));
  const max = toLocalInput(new Date(now.getTime() + SCHEDULE_MAX_LEAD_DAYS * 86_400_000));

  const run = (action: () => Promise<ScheduleActionResult>, removes: boolean) => {
    setResult(null);
    startTransition(async () => {
      const outcome = await action();
      setResult(outcome);
      setConfirming(null);
      if (outcome.success && removes) {
        setGone(outcome.success);
      }
    });
  };

  async function cancelPost(): Promise<ScheduleActionResult> {
    try {
      return await deleteScheduled(postId);
    } catch {
      // Browser-to-Server-Action transport can fail after the API accepts the request.
      // Offer a separate read, never replay the cancellation or claim it worked.
      return {
        error: 'We could not confirm that the scheduled post was cancelled.',
        checkStatus: true,
      };
    }
  }

  if (gone) {
    return (
      <p role="status" className="text-sm text-success">
        {gone}
      </p>
    );
  }

  if (recoveryHref) {
    return (
      <div className="space-y-8">
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {result?.error}
        </p>
        <Link href={recoveryHref} prefetch={false} className="nx-btn-secondary" ref={recoveryRef}>
          Check this post’s status
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-12">
      {result?.error ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {result.error}
        </p>
      ) : null}
      {result?.success ? (
        <p role="status" className="rounded-md bg-success-subtle px-12 py-8 text-sm text-success">
          {result.success}
        </p>
      ) : null}

      <form
        className="flex flex-wrap items-end gap-8"
        onSubmit={(event) => {
          event.preventDefault();
          run(() => reschedulePost(postId, localToInstant(when)), false);
        }}
      >
        <div>
          <label htmlFor={`${id}-when`} className="nx-label">
            Publish at (your local time)
          </label>
          <input
            id={`${id}-when`}
            type="datetime-local"
            className="nx-input w-auto"
            value={when}
            min={min}
            max={max}
            onChange={(event) => setWhen(event.target.value)}
            aria-invalid={Boolean(result?.timeError)}
            aria-describedby={`${id}-when-hint${result?.timeError ? ` ${id}-when-error` : ''}`}
            required
            // The value and bounds are local wall-clock times: the server render uses the server's zone
            // and the browser corrects them on hydration, which is the intended result, not a mismatch.
            suppressHydrationWarning
          />
        </div>
        <button type="submit" className="nx-btn-secondary" disabled={pending || !when}>
          {pending && confirming === null ? 'Moving…' : 'Move'}
        </button>
        <p id={`${id}-when-hint`} className="w-full text-xs text-text-subtle">
          At least {SCHEDULE_MIN_LEAD_MINUTES} minutes and at most {SCHEDULE_MAX_LEAD_DAYS} days
          ahead.
        </p>
        {result?.timeError ? (
          <p id={`${id}-when-error`} className="w-full text-xs text-danger">
            {result.timeError}
          </p>
        ) : null}
      </form>

      {confirming === null ? (
        <div className="flex flex-wrap gap-8">
          <button
            type="button"
            className="nx-btn-primary"
            disabled={pending}
            onClick={() => setConfirming('publish')}
          >
            Publish now
          </button>
          <button
            type="button"
            className="nx-btn-ghost"
            disabled={pending}
            onClick={() => setConfirming('delete')}
          >
            Delete
          </button>
        </div>
      ) : (
        <div
          role="group"
          aria-labelledby={`${id}-confirm`}
          className="flex flex-wrap items-center gap-8 rounded-md border border-border p-12"
        >
          <p id={`${id}-confirm`} className="text-sm text-text">
            {confirming === 'publish'
              ? 'Publish this now? It goes to your followers immediately and is dated now, not at its scheduled time.'
              : 'Delete this scheduled post? It will not be published and cannot be recovered.'}
          </p>
          <button
            type="button"
            className={confirming === 'publish' ? 'nx-btn-primary' : 'nx-btn-danger'}
            disabled={pending}
            onClick={() =>
              confirming === 'publish' ? run(() => publishNow(postId), true) : run(cancelPost, true)
            }
          >
            {pending ? 'Working…' : confirming === 'publish' ? 'Publish now' : 'Delete'}
          </button>
          <button
            type="button"
            className="nx-btn-ghost"
            disabled={pending}
            onClick={() => setConfirming(null)}
            ref={cancelRef}
          >
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}
