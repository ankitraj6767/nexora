'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { CommunityView } from '@/lib/types';
import { viewerStanding } from '@/lib/communities';
import { joinCommunity, leaveCommunity } from '../../communities/community-actions';

/**
 * The primary membership control.
 *
 * <h2>Five standings, not two</h2>
 * `viewerRole == null` is not "can join". The viewer may be banned, may already have a request waiting, or the
 * community may be quarantined — and each needs different copy and a different control. Collapsing them into
 * "member or not" is how a banned account gets a Join button that always fails, which is the exact outcome
 * `viewerBanned` exists to prevent.
 *
 * <h2>Nothing here is optimistic</h2>
 * Joining is a real membership change with a queue behind it, and the server decides whether the outcome is
 * `JOINED` or `REQUESTED` — the setting can change between this render and the click. Flipping the label
 * optimistically would mean guessing that outcome, and guessing wrong tells somebody they are in a community they
 * are only queued for.
 *
 * Leaving is confirmed because it is consequential and, for an approval-gated community, not freely reversible:
 * getting back in means another review.
 */
export function MembershipButton({ community }: { community: CommunityView }) {
  const [outcome, setOutcome] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  const standing = viewerStanding(community);

  function join() {
    setError(null);
    startTransition(async () => {
      const result = await joinCommunity(community.id, community.slug);
      if (!result.ok) {
        setError(result.error ?? 'We could not join that community.');
        return;
      }
      // Branch on what the server did, not on what the button said it would do.
      setOutcome(
        result.state === 'JOINED' ? 'You are in.' : 'Request sent. A moderator will review it.',
      );
      router.refresh();
    });
  }

  function leave() {
    setError(null);
    startTransition(async () => {
      const result = await leaveCommunity(community.id, community.slug);
      if (result.ok) {
        setConfirmingLeave(false);
        router.refresh();
      } else {
        // The owner's refusal arrives here, and its message is the server's own: transfer ownership or close
        // the community first. Surfaced verbatim rather than reworded — it names the two ways out.
        setError(result.error ?? 'We could not leave that community.');
      }
    });
  }

  if (outcome) {
    return (
      <p aria-live="polite" className="shrink-0 text-xs text-text-muted">
        {outcome}
      </p>
    );
  }

  if (standing === 'banned') {
    // No control at all. A disabled button invites repeated attempts; the banner on the page explains it.
    return null;
  }

  if (standing === 'quarantined') {
    return (
      <p className="shrink-0 text-xs text-text-subtle">
        Joining is paused while this community is reviewed.
      </p>
    );
  }

  if (standing === 'pending') {
    return (
      <div className="shrink-0 text-right">
        <p className="text-xs font-medium text-text">Request waiting</p>
        {/*
          Deliberately not a withdraw button. Withdrawing needs the *request* id, and `CommunityView` does not
          carry one — it only reports that a request is pending. The id lives on
          `GET /communities/join-requests/mine`, so the control belongs where that list is rendered rather than
          here, where it would need a second call on every community page to find an id it usually does not need.
        */}
        <p className="text-2xs text-text-subtle">Manage it from Communities</p>
      </div>
    );
  }

  if (standing === 'member') {
    if (confirmingLeave) {
      return (
        <div className="shrink-0 space-y-4 rounded-md border border-danger p-8 text-right">
          <p className="text-2xs text-text">
            Leave this community?
            {community.approvalRequired ? ' Getting back in needs another review.' : ''}
          </p>
          <div className="flex items-center justify-end gap-4">
            <button
              type="button"
              onClick={leave}
              disabled={isPending}
              className="nx-btn-danger px-12 text-xs"
            >
              {isPending ? 'Leaving…' : 'Leave'}
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirmingLeave(false);
                setError(null);
              }}
              disabled={isPending}
              className="nx-btn-ghost px-12 text-xs"
            >
              Stay
            </button>
          </div>
          {error ? (
            <p role="alert" className="text-2xs text-danger">
              {error}
            </p>
          ) : null}
        </div>
      );
    }

    return (
      <div className="shrink-0 text-right">
        <button type="button" onClick={() => setConfirmingLeave(true)} className="nx-btn-secondary">
          Leave
        </button>
        {error ? (
          <p role="alert" className="mt-4 max-w-xs text-xs text-danger">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="shrink-0 text-right">
      <button type="button" onClick={join} disabled={isPending} className="nx-btn-primary">
        {isPending ? 'Working…' : community.approvalRequired ? 'Ask to join' : 'Join'}
      </button>
      {error ? (
        <p role="alert" className="mt-4 max-w-xs text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
