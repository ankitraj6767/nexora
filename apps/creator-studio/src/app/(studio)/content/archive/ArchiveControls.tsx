'use client';
import { useEffect, useRef, useState } from 'react';
import { changeArchive, readArchiveCurrent } from './archive-actions';
import {
  expectedArchiveState,
  sameArchiveContext,
  sameArchiveSnapshot,
  type ArchiveSnapshot,
  type ArchiveVerb,
} from './archive-receipt';

const audiences: Record<string, string> = {
  PUBLIC: 'Public',
  FOLLOWERS: 'Followers',
  FRIENDS: 'Friends',
  CLOSE_FRIENDS: 'Close friends',
  PRIVATE: 'Only me',
  CUSTOM: 'Custom',
};
export function ArchiveControls({
  target,
  verb,
  onChanged,
}: {
  target: ArchiveSnapshot;
  verb: ArchiveVerb;
  onChanged: () => void;
}) {
  const [confirming, setConfirming] = useState(false),
    [pending, setPending] = useState(false),
    [review, setReview] = useState(false),
    [refresh, setRefresh] = useState(false),
    [error, setError] = useState<string | null>(null);
  const gate = useRef(false),
    reviewGate = useRef(false),
    refreshGate = useRef(false),
    active = useRef(true),
    confirmGate = useRef(false),
    baseline = useRef<ArchiveSnapshot | null>(null);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function commit() {
    if (
      !active.current ||
      gate.current ||
      reviewGate.current ||
      refreshGate.current ||
      !confirming ||
      !confirmGate.current
    )
      return;
    gate.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await changeArchive(target, verb);
      if (!active.current) return;
      if (
        result.snapshot &&
        sameArchiveContext(target, result.snapshot) &&
        expectedArchiveState(result.snapshot, verb)
      ) {
        confirmGate.current = false;
        onChanged();
      } else {
        setError(result.error ?? 'The post status could not be confirmed.');
        baseline.current = result.baseline ?? (result.snapshot ? target : null);
        reviewGate.current = Boolean(result.check ?? result.snapshot);
        setReview(reviewGate.current);
        refreshGate.current = Boolean(result.refresh);
        setRefresh(refreshGate.current);
      }
    } catch {
      if (active.current) {
        // The caller lost the action response. Compare the current full selected snapshot, never replay.
        baseline.current = target;
        reviewGate.current = true;
        setReview(true);
        setError(
          'The post status could not be confirmed. Check the current post before trying again.',
        );
      }
    } finally {
      gate.current = false;
      if (active.current) setPending(false);
    }
  }
  async function check() {
    if (!active.current || gate.current || !reviewGate.current) return;
    gate.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await readArchiveCurrent(target.postId);
      if (!active.current) return;
      const current = result.snapshot,
        prior = baseline.current ?? target;
      if (current && sameArchiveContext(prior, current) && expectedArchiveState(current, verb)) {
        confirmGate.current = false;
        reviewGate.current = false;
        onChanged();
      } else if (current && sameArchiveSnapshot(prior, current)) {
        reviewGate.current = false;
        setReview(false);
        confirmGate.current = false;
        setConfirming(false);
        setError('The previous post status is still current. You may explicitly confirm again.');
      } else
        setError('The current post could not be matched. Refresh the list before trying again.');
    } catch {
      if (active.current)
        setError('The current post could not be read. Check again before retrying.');
    } finally {
      gate.current = false;
      if (active.current) setPending(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-8 text-xs">
      {error ? (
        <p role="alert" className="text-danger">
          {error}
        </p>
      ) : null}
      {review ? (
        <>
          <button type="button" className="nx-btn-secondary" disabled={pending} onClick={check}>
            Check current post
          </button>
          <button
            type="button"
            className="nx-btn-ghost"
            disabled={pending}
            onClick={() => window.location.reload()}
          >
            Refresh list
          </button>
        </>
      ) : refresh ? (
        <button type="button" className="nx-btn-secondary" onClick={() => window.location.reload()}>
          Refresh list
        </button>
      ) : confirming ? (
        <>
          <span className="text-text-muted">
            {verb === 'archive'
              ? 'Archive this post? It will be hidden from its audience, not deleted.'
              : `Restore this post to its existing audience (${audiences[target.audience] ?? target.audience})?`}
          </span>
          <button type="button" className="nx-btn-primary" disabled={pending} onClick={commit}>
            {pending ? 'Checking…' : verb === 'archive' ? 'Confirm archive' : 'Confirm restore'}
          </button>
          <button
            type="button"
            className="nx-btn-ghost"
            disabled={pending}
            onClick={() => {
              confirmGate.current = false;
              setConfirming(false);
            }}
          >
            Cancel
          </button>
        </>
      ) : (
        <button
          type="button"
          className="nx-btn-ghost"
          onClick={() => {
            confirmGate.current = true;
            setConfirming(true);
            setError(null);
          }}
        >
          {verb === 'archive' ? 'Archive' : 'Restore'}
        </button>
      )}
    </div>
  );
}
