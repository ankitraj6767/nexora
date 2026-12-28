'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { scheduledStatusHref } from './status-copy';
import type { ScheduledMutationReceipt } from './scheduled-receipt';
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
  ownerId,
  postId,
  scheduledFor,
  onReceipt,
  onEditCaption,
}: {
  ownerId: string;
  postId: string;
  scheduledFor: string;
  onReceipt?: (receipt: ScheduledMutationReceipt) => void;
  onEditCaption?: () => void;
}) {
  const id = useId();
  const [when, setWhen] = useState(() => toLocalInput(new Date(scheduledFor)));
  const [confirming, setConfirming] = useState<Confirming>(null);
  const [result, setResult] = useState<ScheduleActionResult | null>(null);
  const [pending, startTransition] = useTransition();
  const [gone, setGone] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const recoveryRef = useRef<HTMLAnchorElement>(null);
  // A synchronous gate covers rapid clicks before React has committed the disabled pending UI.
  const writeGate = useRef(false);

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

  const run = (
    action: () => Promise<ScheduleActionResult>,
    removes: boolean,
    transportFailure: ScheduleActionResult,
  ) => {
    if (writeGate.current) return;
    writeGate.current = true;
    setResult(null);
    startTransition(async () => {
      // A browser-to-Server-Action failure can occur after the API has committed. Do not replay it.
      let outcome: ScheduleActionResult;
      try {
        outcome = await action();
      } catch {
        outcome = transportFailure;
      }
      setResult(outcome);
      setConfirming(null);
      // A terminal or uncertain outcome keeps the gate closed until a fresh read/navigation.
      if (!outcome.checkStatus && !(outcome.success && removes)) writeGate.current = false;
      if (outcome.success && outcome.receipt) onReceipt?.(outcome.receipt);
      if (outcome.success && removes) {
        setGone(outcome.success);
      }
    });
  };

  async function cancelPost(): Promise<ScheduleActionResult> {
    try {
      return await deleteScheduled(ownerId, postId);
    } catch {
      // Browser-to-Server-Action transport can fail after the API accepts the request.
      // Offer a separate read, never replay the cancellation or claim it worked.
      return {
        error: 'We could not confirm that the scheduled post was cancelled.',
        checkStatus: true,
      };
    }
  }

  function movePost() {
    const requestedFor = localToInstant(when);
    run(() => reschedulePost(ownerId, postId, requestedFor), false, {
      error:
        'We could not confirm the new scheduled time. Check this post’s status before trying again.',
      checkStatus: true,
      recoveryKind: 'move',
      ...(requestedFor ? { requestedFor } : {}),
    });
  }

  function publishPost() {
    run(() => publishNow(ownerId, postId), true, {
      error: 'We could not confirm publication. Check this post’s status before trying again.',
      checkStatus: true,
      recoveryKind: 'publish',
    });
  }

  if (gone) {
    return (
      <div className="space-y-8">
        <p role="status" className="text-sm text-success">
          {gone}
        </p>
        {result?.receipt?.state === 'PUBLISHED' ? (
          <button
            type="button"
            className="nx-btn-secondary"
            onClick={() => window.location.reload()}
          >
            Refresh scheduled list
          </button>
        ) : null}
      </div>
    );
  }

  if (recoveryHref) {
    return (
      <div className="space-y-8">
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {result?.error}
        </p>
        {result?.requestedFor ? (
          <p className="text-sm text-text-muted">
            Requested time (UTC): <time dateTime={result.requestedFor}>{result.requestedFor}</time>
          </p>
        ) : null}
        <Link
          href={recoveryHref}
          prefetch={false}
          className="nx-btn-secondary"
          ref={recoveryRef}
          {...(result?.recoveryKind ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
        >
          Check this post’s status
        </Link>
        {result?.recoveryKind ? (
          <p className="text-xs text-text-subtle">
            Check the current status in a new tab. If it is still scheduled, return to Scheduled
            posts from that check before making another change.
          </p>
        ) : null}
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
        <div className="space-y-8">
          <p role="status" className="rounded-md bg-success-subtle px-12 py-8 text-sm text-success">
            {result.success}
          </p>
          {result.receipt?.state === 'SCHEDULED' ? (
            <button
              type="button"
              className="nx-btn-secondary"
              onClick={() => window.location.reload()}
            >
              Refresh scheduled list
            </button>
          ) : null}
        </div>
      ) : null}

      <form
        className="flex flex-wrap items-end gap-8"
        onSubmit={(event) => {
          event.preventDefault();
          movePost();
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
            disabled={pending}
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
        <button
          type="submit"
          className="nx-btn-secondary"
          disabled={pending || !localToInstant(when)}
        >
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
          {onEditCaption ? (
            <button
              type="button"
              className="nx-btn-secondary"
              disabled={pending}
              onClick={() => {
                if (!writeGate.current) {
                  writeGate.current = true;
                  onEditCaption();
                }
              }}
            >
              Edit caption
            </button>
          ) : null}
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
              ? 'Publish this now? It will be available to the selected audience immediately and dated now, not at its scheduled time.'
              : 'Delete this scheduled post? It will not be published and cannot be recovered.'}
          </p>
          <button
            type="button"
            className={confirming === 'publish' ? 'nx-btn-primary' : 'nx-btn-danger'}
            disabled={pending}
            onClick={() =>
              confirming === 'publish'
                ? publishPost()
                : run(cancelPost, true, {
                    error: 'We could not confirm that the scheduled post was cancelled.',
                    checkStatus: true,
                  })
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
