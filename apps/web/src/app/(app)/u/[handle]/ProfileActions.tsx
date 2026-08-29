'use client';

import { useOptimistic, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { ReasonOption } from '@/lib/types';
import { ReportDialog } from '../../ReportDialog';
import {
  addCloseFriend,
  block,
  follow,
  mute,
  removeCloseFriend,
  sendFriendRequest,
  unfollow,
  unfriend,
  unmute,
  acceptFriendRequest,
  cancelFriendRequest,
  declineFriendRequest,
} from '../../graph-actions';

/**
 * The relationship controls on a profile.
 *
 * <h2>Two independent relationships, two independent buttons</h2>
 * Nexora has both following (asymmetric, no consent) and friendship (mutual, requires acceptance), and
 * they are genuinely orthogonal — you can follow someone you are not friends with and vice versa. A
 * single merged "Connect" button would have to pick one, and whichever it picked would make the other
 * unreachable. So there are two.
 *
 * <h2>Where optimism stops</h2>
 * Brief §81 permits optimistic updates for safe, reversible operations and forbids them for anything
 * consequential. Following qualifies: it is one click to undo and the server is idempotent, so the
 * button flips immediately.
 *
 * Friend requests do not. Sending one puts a notification in front of another person, and showing
 * "Requested" before the server agrees means a failed request leaves the user believing they have
 * reached out when they have not.
 *
 * Blocking least of all — and it is not merely non-optimistic, it navigates away. The block gate does
 * not care which side is asking, so once the block lands this profile returns 404 to the blocker too.
 * Re-rendering in place would show an error on a page that legitimately no longer exists.
 */

export function ProfileActions({
  targetId,
  handle,
  displayName,
  relationshipLabel,
  following,
  friends,
  closeFriend,
  muted,
  outgoingRequestId,
  incomingRequestId,
  reasons,
}: {
  targetId: string;
  handle: string;
  displayName: string;
  /** `SELF`, `FRIENDS`, `MUTUAL`, `FOLLOWING`, `FOLLOWS_YOU`, `REQUESTED` or `NONE`. */
  relationshipLabel: string;
  following: boolean;
  friends: boolean;
  closeFriend: boolean;
  muted: boolean;
  /** Present when the viewer has a pending request to this account, and the id needed to withdraw it. */
  outgoingRequestId?: string;
  /** Present when this account has a pending request to the viewer. */
  incomingRequestId?: string;
  reasons: ReasonOption[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  /*
   * `following` from the relationship endpoint is the source of truth, but it reports only *active*
   * edges. An account with follow approval switched on leaves the edge `PENDING`, which reads as
   * `following: false` — correct, and not the whole story. `pendingFollow` carries that third state,
   * seeded from the label so a reload keeps showing "Requested".
   */
  const [pendingFollow, setPendingFollow] = useState(
    relationshipLabel === 'REQUESTED' && !following,
  );

  const [optimisticFollowing, applyFollowing] = useOptimistic(
    following,
    (_state, next: boolean) => next,
  );

  // Friendship state is not optimistic, so it is plain state updated only after the server agrees.
  const [friendState, setFriendState] = useState<{
    friends: boolean;
    outgoingRequestId?: string;
    incomingRequestId?: string;
  }>({ friends, outgoingRequestId, incomingRequestId });

  const [closeFriendState, setCloseFriendState] = useState(closeFriend);
  const [mutedState, setMutedState] = useState(muted);

  /** Runs an action, surfacing the server's own message on failure. */
  function run(action: () => Promise<{ ok: boolean; error?: string }>, onSuccess?: () => void) {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await action();
      if (result.ok) {
        onSuccess?.();
      } else {
        setError(result.error ?? 'That did not work. Try again.');
      }
    });
  }

  function toggleFollow() {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      if (optimisticFollowing || pendingFollow) {
        applyFollowing(false);
        const result = await unfollow(targetId, handle);
        if (result.ok) {
          setPendingFollow(false);
        } else {
          setError(result.error ?? 'We could not unfollow that account.');
        }
        return;
      }

      applyFollowing(true);
      const result = await follow(targetId, handle);
      if (!result.ok) {
        // No manual rollback needed: useOptimistic discards the optimistic value when the transition
        // ends. Reporting why is the part that needs doing.
        setError(result.error ?? 'We could not follow that account.');
        return;
      }
      if (result.pending) {
        // Not a failure. The edge exists and grants nothing until approved, so the button must say so
        // rather than claiming a follow that is not yet in force.
        setPendingFollow(true);
        setNotice(`${displayName} approves followers, so your request is waiting.`);
      }
    });
  }

  const followLabel = pendingFollow
    ? 'Requested'
    : optimisticFollowing
      ? 'Following'
      : relationshipLabel === 'FOLLOWS_YOU'
        ? 'Follow back'
        : 'Follow';

  return (
    <div className="flex flex-col items-end gap-8">
      <div className="flex flex-wrap items-center justify-end gap-8">
        <button
          type="button"
          onClick={toggleFollow}
          disabled={isPending}
          aria-pressed={optimisticFollowing || pendingFollow}
          className={optimisticFollowing || pendingFollow ? 'nx-btn-secondary' : 'nx-btn-primary'}
        >
          {followLabel}
        </button>

        {/* --- friendship, which is a separate relationship with its own lifecycle --- */}

        {friendState.friends ? (
          <button
            type="button"
            onClick={() =>
              run(
                () => unfriend(targetId, handle),
                () =>
                  setFriendState({
                    friends: false,
                    outgoingRequestId: undefined,
                    incomingRequestId: undefined,
                  }),
              )
            }
            disabled={isPending}
            className="nx-btn-secondary"
          >
            Friends
          </button>
        ) : friendState.incomingRequestId ? (
          // They asked first. Accept and decline, rather than an "Add friend" button that would
          // silently accept — the server auto-accepts a reciprocal send, so a single button here
          // would work but would hide the fact that somebody was waiting on a reply.
          <>
            <button
              type="button"
              onClick={() => {
                const requestId = friendState.incomingRequestId;
                if (!requestId) {
                  return;
                }
                run(
                  () => acceptFriendRequest(requestId, handle),
                  () =>
                    setFriendState({
                      friends: true,
                      outgoingRequestId: undefined,
                      incomingRequestId: undefined,
                    }),
                );
              }}
              disabled={isPending}
              className="nx-btn-primary"
            >
              Accept request
            </button>
            <button
              type="button"
              onClick={() => {
                const requestId = friendState.incomingRequestId;
                if (!requestId) {
                  return;
                }
                run(
                  () => declineFriendRequest(requestId, handle),
                  () =>
                    setFriendState({
                      friends: false,
                      outgoingRequestId: undefined,
                      incomingRequestId: undefined,
                    }),
                );
              }}
              disabled={isPending}
              className="nx-btn-secondary"
            >
              Decline
            </button>
          </>
        ) : friendState.outgoingRequestId ? (
          <button
            type="button"
            onClick={() => {
              const requestId = friendState.outgoingRequestId;
              if (!requestId) {
                return;
              }
              run(
                () => cancelFriendRequest(requestId, handle),
                () =>
                  setFriendState({
                    friends: false,
                    outgoingRequestId: undefined,
                    incomingRequestId: undefined,
                  }),
              );
            }}
            disabled={isPending}
            className="nx-btn-secondary"
          >
            Requested
          </button>
        ) : (
          <button
            type="button"
            onClick={() =>
              run(async () => {
                const result = await sendFriendRequest(targetId, handle);
                if (result.ok) {
                  // ACCEPTED means the target had already sent one and this call completed the
                  // friendship, so the button becomes "Friends" rather than "Requested".
                  setFriendState(
                    result.state === 'ACCEPTED'
                      ? {
                          friends: true,
                          outgoingRequestId: undefined,
                          incomingRequestId: undefined,
                        }
                      : {
                          friends: false,
                          outgoingRequestId: result.requestId,
                          incomingRequestId: undefined,
                        },
                  );
                }
                return result;
              })
            }
            disabled={isPending}
            className="nx-btn-secondary"
          >
            Add friend
          </button>
        )}

        {/*
          A disclosure, not a custom popover. <details>/<summary> is keyboard accessible, closes on
          Escape and needs no focus management, none of which a div-with-onClick gets for free.
        */}
        <details className="relative">
          <summary
            className="nx-btn-secondary cursor-pointer list-none px-12 marker:content-none"
            aria-label={`More actions for ${displayName}`}
          >
            <span aria-hidden="true">···</span>
          </summary>

          <div className="absolute right-0 z-popover mt-4 w-64 rounded-lg border border-border bg-surface-raised p-4 shadow-lg">
            <button
              type="button"
              onClick={() =>
                run(
                  () => (mutedState ? unmute(targetId, handle) : mute(targetId, handle)),
                  () => setMutedState(!mutedState),
                )
              }
              disabled={isPending}
              className="nx-btn-ghost w-full justify-start px-12 text-xs"
            >
              {mutedState ? 'Unmute' : 'Mute'}
            </button>

            {/*
              Close friends is offered only to friends, because the server refuses it otherwise. A
              control that always 403s is worse than one that is absent.
            */}
            {friendState.friends ? (
              <button
                type="button"
                onClick={() =>
                  run(
                    () =>
                      closeFriendState
                        ? removeCloseFriend(targetId, handle)
                        : addCloseFriend(targetId, handle),
                    () => setCloseFriendState(!closeFriendState),
                  )
                }
                disabled={isPending}
                className="nx-btn-ghost w-full justify-start px-12 text-xs"
              >
                {closeFriendState ? 'Remove from close friends' : 'Add to close friends'}
              </button>
            ) : null}

            <ReportDialog
              targetType="PROFILE"
              targetId={targetId}
              targetLabel={displayName}
              sourceSurface="PROFILE"
              reasons={reasons}
            />

            <button
              type="button"
              onClick={() =>
                run(
                  () => block(targetId, handle),
                  () => {
                    // The profile 404s to the blocker as well once the block lands, so staying here
                    // would render an error on a page that correctly no longer exists.
                    router.push('/feed');
                  },
                )
              }
              disabled={isPending}
              className="nx-btn-ghost w-full justify-start px-12 text-xs text-danger hover:text-danger"
            >
              Block
            </button>
          </div>
        </details>
      </div>

      {/*
        There is deliberately no Message button, and `canMessage` is deliberately not a prop.

        The server computes `ProfileView.canMessage` precisely so a client can avoid rendering a control
        that would be refused — it is a good flag and this component should eventually use it. The
        reason it does not is separate and simpler: there is no messaging UI. The `messaging` module is
        fully built on the API (conversations, message requests, receipts, realtime fan-out) and has no
        screen in this app at all, so the button would have nowhere to go.

        Taking the flag and ignoring it would leave a prop that looks wired and is not, so it is not
        accepted here. Tracked in TODO.md alongside the messaging UI.
      */}

      {notice ? (
        <p aria-live="polite" className="max-w-xs text-right text-xs text-text-muted">
          {notice}
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="max-w-xs text-right text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
