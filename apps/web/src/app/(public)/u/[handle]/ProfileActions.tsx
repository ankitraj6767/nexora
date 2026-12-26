'use client';

import { useOptimistic, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { ReasonOption } from '@/lib/types';
import { ReportDialog } from '@/app/(app)/ReportDialog';
import {
  addCloseFriend,
  block,
  follow,
  mute,
  removeCloseFriend,
  restrict,
  sendFriendRequest,
  unfollow,
  unfriend,
  unmute,
  unrestrict,
  acceptFriendRequest,
  cancelFriendRequest,
  declineFriendRequest,
} from '@/app/(app)/graph-actions';
import { openDirect } from '@/app/(app)/messages/messaging-actions';
import { useAnalytics } from '@/app/_analytics/AnalyticsProvider';
import { useT } from '@/i18n/client';

/**
 * The relationship controls on a profile.
 *
 * <h2>Two independent relationships, two independent buttons</h2>
 * Nexora has both following (asymmetric, can require approval) and friendship (mutual, requires acceptance), and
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
  viewerId,
  handle,
  displayName,
  relationshipLabel,
  relationshipAvailable = true,
  following,
  followPending,
  friends,
  closeFriend,
  muted,
  outgoingRequestId,
  incomingRequestId,
  reasons,
}: {
  targetId: string;
  viewerId?: string;
  handle: string;
  displayName: string;
  /** `SELF`, `FRIENDS`, `MUTUAL`, `FOLLOWING`, `FOLLOWS_YOU`, `REQUESTED` or `NONE`. */
  relationshipLabel: string;
  relationshipAvailable?: boolean;
  following: boolean;
  followPending?: boolean;
  friends: boolean;
  closeFriend: boolean;
  muted: boolean;
  /** Present when the viewer has a pending request to this account, and the id needed to withdraw it. */
  outgoingRequestId?: string;
  /** Present when this account has a pending request to the viewer. */
  incomingRequestId?: string;
  /*
   * `ProfileView.canMessage` is deliberately NOT a prop.
   *
   * Not because it is unavailable — the server computes it and this component could take it — but
   * because consuming it would break the message-request queue and leak the recipient's filtering
   * decision to the sender. The full reasoning is at the Message button below, since that is where
   * somebody would reach for the flag.
   */
  reasons: ReasonOption[];
}) {
  const t = useT();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const { track } = useAnalytics();
  const [error, setError] = useState<string | null>(null);
  const followLock = useRef<string | null>(null);
  const friendLock = useRef<string | null>(null);
  const [uncertain, setUncertain] = useState<{
    targetId: string;
    follow: boolean;
    friend: boolean;
  } | null>(null);
  const followUnconfirmed = uncertain?.targetId === targetId && uncertain.follow;
  const friendUnconfirmed = uncertain?.targetId === targetId && uncertain.friend;
  function needReconciliation(kind: 'follow' | 'friend') {
    if (kind === 'follow') followLock.current = targetId;
    else friendLock.current = targetId;
    setUncertain((prior) => ({
      targetId,
      follow: kind === 'follow' || (prior?.targetId === targetId && prior.follow),
      friend: kind === 'friend' || (prior?.targetId === targetId && prior.friend),
    }));
  }
  const [notice, setNotice] = useState<string | { kind: 'followPending' } | null>(null);

  // The profile's REQUESTED relationship label is friendship, not following. Only the
  // viewer's explicit outgoing-pending projection or this exact follow receipt may show Requested.
  // Retire local state when the server supplies a changed pending/active projection.
  const [pendingReceipt, setPendingReceipt] = useState<{
    targetId: string;
    source: boolean | undefined;
    pending: boolean;
  } | null>(null);
  const currentReceipt =
    pendingReceipt?.targetId === targetId && pendingReceipt.source === followPending && !following
      ? pendingReceipt
      : null;
  if (pendingReceipt && !currentReceipt) setPendingReceipt(null);
  const pendingFollow = !following && (currentReceipt?.pending ?? followPending === true);

  const [optimisticFollowing, applyFollowing] = useOptimistic(
    following,
    (_state, next: boolean) => next,
  );

  // Keep an exact confirmed mutation only over its unchanged server source. A new authorized
  // server projection (including acceptance/cancellation in another tab or a new request ID)
  // supersedes it permanently. The parent keys this component by both viewer and target.
  type FriendState = { friends: boolean; outgoingRequestId?: string; incomingRequestId?: string };
  const serverFriendState: FriendState = { friends, outgoingRequestId, incomingRequestId };
  const friendSource = JSON.stringify([
    targetId,
    friends,
    outgoingRequestId ?? null,
    incomingRequestId ?? null,
  ]);
  const [friendReceipt, setFriendReceipt] = useState<{ source: string; state: FriendState } | null>(
    null,
  );
  const currentFriendReceipt =
    relationshipAvailable && friendReceipt?.source === friendSource ? friendReceipt : null;
  if (friendReceipt && !currentFriendReceipt) setFriendReceipt(null);
  const friendState = currentFriendReceipt?.state ?? serverFriendState;
  function setFriendState(state: FriendState) {
    setFriendReceipt({ source: friendSource, state });
  }

  const [closeFriendState, setCloseFriendState] = useState(closeFriend);
  const [mutedState, setMutedState] = useState(muted);

  /*
   * Restriction has no readable state: the API deliberately never reports it (see graph-actions.ts). So it
   * starts unknown and both actions are offered; after one succeeds on this page, only its opposite is. The
   * restricted person's own view of this profile never shows any of it — these controls exist only in the
   * viewer's menu of somebody else.
   */
  const [restrictedState, setRestrictedState] = useState<boolean | null>(null);
  const [restrictPrompt, setRestrictPrompt] = useState<'restrict' | 'unrestrict' | null>(null);

  /** Runs an action, surfacing the server's own message on failure. */
  function run(
    action: () => Promise<{ ok: boolean; error?: string; code?: string }>,
    onSuccess?: () => void,
    kind?: 'friend',
  ) {
    if (kind && (!relationshipAvailable || friendLock.current === targetId)) return;
    if (kind) friendLock.current = targetId;
    setError(null);
    setNotice(null);
    startTransition(async () => {
      let unknown = false;
      try {
        const result = await action();
        if (result.ok) {
          onSuccess?.();
        } else {
          if (kind && result.code === 'RELATIONSHIP_UNCONFIRMED') {
            unknown = true;
            needReconciliation(kind);
          } else setError(result.error ?? t('profile.publicActions.failed'));
        }
      } catch (caught) {
        if (kind) {
          unknown = true;
          needReconciliation(kind);
        } else throw caught; // Preserve framework redirects and existing non-relationship action behavior.
      } finally {
        if (kind && !unknown && friendLock.current === targetId) friendLock.current = null;
      }
    });
  }

  function toggleFollow() {
    if (!relationshipAvailable || followLock.current === targetId) return;
    followLock.current = targetId;
    setError(null);
    setNotice(null);
    startTransition(async () => {
      let unknown = false;
      try {
        if (optimisticFollowing || pendingFollow) {
          applyFollowing(false);
          const result = await unfollow(targetId, handle);
          if (result.ok) {
            setPendingReceipt({ targetId, source: followPending, pending: false });
          } else {
            if (result.code === 'RELATIONSHIP_UNCONFIRMED') {
              unknown = true;
              needReconciliation('follow');
            } else setError(result.error ?? t('profile.publicActions.unfollowFailed'));
          }
          return;
        }

        applyFollowing(true);
        const result = await follow(targetId, handle);
        if (!result.ok) {
          // No manual rollback needed: useOptimistic discards the optimistic value when the transition
          // ends. Reporting why is the part that needs doing.
          if (result.code === 'RELATIONSHIP_UNCONFIRMED') {
            unknown = true;
            needReconciliation('follow');
          } else setError(result.error ?? t('profile.publicActions.followFailed'));
          return;
        }
        track('follow_created', {
          targetUserId: targetId,
          source: 'profile',
          requiredApproval: result.pending === true,
        });
        if (result.pending) {
          // Not a failure. The edge exists and grants nothing until approved, so the button must say so
          // rather than claiming a follow that is not yet in force.
          setPendingReceipt({ targetId, source: followPending, pending: true });
          setNotice({ kind: 'followPending' });
        }
      } catch {
        unknown = true;
        needReconciliation('follow');
      } finally {
        if (!unknown && followLock.current === targetId) followLock.current = null;
      }
    });
  }

  const followLabel = pendingFollow
    ? t('profile.publicActions.requested')
    : optimisticFollowing
      ? t('profile.publicActions.following')
      : relationshipLabel === 'FOLLOWS_YOU'
        ? t('profile.publicActions.followBack')
        : t('profile.publicActions.follow');

  const visibleNotice =
    typeof notice === 'string'
      ? notice
      : notice?.kind === 'followPending' && pendingFollow
        ? t('profile.publicActions.followPending', { name: displayName })
        : null;

  return (
    <div className="flex flex-col items-end gap-8">
      <div className="flex flex-wrap items-center justify-end gap-8">
        {relationshipAvailable ? (
          <button
            type="button"
            onClick={toggleFollow}
            disabled={isPending || followUnconfirmed}
            aria-pressed={optimisticFollowing || pendingFollow}
            className={optimisticFollowing || pendingFollow ? 'nx-btn-secondary' : 'nx-btn-primary'}
          >
            {followLabel}
          </button>
        ) : null}

        {/*
          Message. Always offered on a profile the viewer can actually see.

          This was briefly gated on `ProfileView.canMessage`, and that was wrong in two ways at once.

          `canMessage` is `WHO_CAN_MESSAGE.satisfiedBy(relationship)`, and its javadoc justifies hiding
          the control on the grounds that "sending would be refused". That premise does not match what
          the server does. A message the recipient's setting does not admit is *stored, not refused* — it
          lands in a PENDING message request with no notification and no badge, and the send returns 201.
          So hiding the button spares nobody a failure; it removes the only route by which a stranger can
          make first contact, which makes the whole message-request queue unreachable from the product.
          That is the same shape as the community-invite gate in TODO.md: complete, correct, tested, and
          impossible to reach.

          The second reason is the more interesting one. Whether a message will be delivered or filtered
          is precisely what the sender must never learn — the server withholds `delivered` for exactly
          that reason, and this client drops it in the action layer. A button that vanishes when the
          recipient has filtered you leaks the same fact through its own absence, and more legibly than a
          status line would.

          The other cases `canMessage` covers are already handled: a blocked pair 404s this entire profile
          in either direction, and `isSelf` renders "Edit profile" instead of this component. So on any
          profile that reaches here, the honest thing is to offer the control and let the send decide.

          Not optimistic and not a link, because the conversation id is not known until the server
          answers. `openDirect` is idempotent, so a double tap cannot split a history in two, and it
          redirects on success — which is why there is no success branch.
        */}
        <button
          type="button"
          onClick={() => run(() => openDirect(targetId))}
          disabled={isPending}
          className="nx-btn-secondary"
        >
          {t('profile.publicActions.message')}
        </button>

        {/* --- friendship, which is a separate relationship with its own lifecycle --- */}

        {!relationshipAvailable ? null : friendState.friends ? (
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
                'friend',
              )
            }
            disabled={isPending || friendUnconfirmed}
            className="nx-btn-secondary"
          >
            {t('profile.publicActions.friends')}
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
                  'friend',
                );
              }}
              disabled={isPending || friendUnconfirmed}
              className="nx-btn-primary"
            >
              {t('profile.publicActions.acceptRequest')}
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
                  'friend',
                );
              }}
              disabled={isPending || friendUnconfirmed}
              className="nx-btn-secondary"
            >
              {t('profile.publicActions.decline')}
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
                'friend',
              );
            }}
            disabled={isPending || friendUnconfirmed}
            className="nx-btn-secondary"
          >
            {t('profile.publicActions.requested')}
          </button>
        ) : (
          <button
            type="button"
            onClick={() =>
              run(
                async () => {
                  const result = await sendFriendRequest(targetId, handle);
                  if (result.ok) {
                    track('friend_request_sent', { targetUserId: targetId, source: 'profile' });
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
                },
                undefined,
                'friend',
              )
            }
            disabled={isPending || friendUnconfirmed}
            className="nx-btn-secondary"
          >
            {t('profile.publicActions.addFriend')}
          </button>
        )}

        {/*
          A disclosure, not a custom popover. <details>/<summary> is keyboard accessible, closes on
          Escape and needs no focus management, none of which a div-with-onClick gets for free.
        */}
        <details className="relative">
          <summary
            className="nx-btn-secondary cursor-pointer list-none px-12 marker:content-none"
            aria-label={t('profile.publicActions.moreActions', { name: displayName })}
          >
            <span aria-hidden="true">···</span>
          </summary>

          <div className="absolute end-0 z-popover mt-4 w-64 rounded-lg border border-border bg-surface-raised p-4 shadow-lg">
            {relationshipAvailable ? (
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
                {mutedState ? t('profile.publicActions.unmute') : t('profile.publicActions.mute')}
              </button>
            ) : null}

            {/*
              Close friends is offered only to friends, because the server refuses it otherwise. A
              control that always 403s is worse than one that is absent.
            */}
            {relationshipAvailable && friendState.friends ? (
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
                {closeFriendState
                  ? t('profile.publicActions.removeCloseFriend')
                  : t('profile.publicActions.addCloseFriend')}
              </button>
            ) : null}

            {restrictPrompt ? (
              <div className="space-y-8 rounded-md bg-surface-sunken p-8">
                <p aria-live="polite" className="text-xs text-text">
                  {restrictPrompt === 'restrict'
                    ? t('profile.publicActions.restrictBody', { name: displayName })
                    : t('profile.publicActions.unrestrictBody', { name: displayName })}
                </p>
                <div className="flex items-center justify-end gap-4">
                  <button
                    type="button"
                    onClick={() => setRestrictPrompt(null)}
                    disabled={isPending}
                    className="nx-btn-ghost px-12 text-xs"
                  >
                    {t('common.cancel')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const restricting = restrictPrompt === 'restrict';
                      run(
                        () =>
                          restricting ? restrict(targetId, handle) : unrestrict(targetId, handle),
                        () => {
                          setRestrictedState(restricting);
                          setRestrictPrompt(null);
                          setNotice(
                            restricting
                              ? t('profile.publicActions.restricted', { name: displayName })
                              : t('profile.publicActions.unrestricted', { name: displayName }),
                          );
                        },
                      );
                    }}
                    disabled={isPending}
                    className="nx-btn-secondary px-12 text-xs"
                  >
                    {restrictPrompt === 'restrict'
                      ? t('profile.publicActions.restrict')
                      : t('profile.publicActions.unrestrict')}
                  </button>
                </div>
              </div>
            ) : (
              <>
                {restrictedState !== true ? (
                  <button
                    type="button"
                    onClick={() => setRestrictPrompt('restrict')}
                    disabled={isPending}
                    className="nx-btn-ghost w-full justify-start px-12 text-xs"
                  >
                    {t('profile.publicActions.restrictEllipsis')}
                  </button>
                ) : null}
                {restrictedState !== false ? (
                  <button
                    type="button"
                    onClick={() => setRestrictPrompt('unrestrict')}
                    disabled={isPending}
                    className="nx-btn-ghost w-full justify-start px-12 text-xs"
                  >
                    {t('profile.publicActions.unrestrictEllipsis')}
                  </button>
                ) : null}
              </>
            )}

            {viewerId ? (
              <ReportDialog
                key={`${viewerId}:${targetId}`}
                expectedViewerId={viewerId}
                targetType="PROFILE"
                targetId={targetId}
                targetLabel={displayName}
                sourceSurface="PROFILE"
                reasons={reasons}
              />
            ) : null}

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
              {t('profile.publicActions.block')}
            </button>
          </div>
        </details>
      </div>

      {visibleNotice ? (
        <p aria-live="polite" className="max-w-xs text-end text-xs text-text-muted">
          {visibleNotice}
        </p>
      ) : null}

      {!relationshipAvailable || followUnconfirmed || friendUnconfirmed ? (
        <div role="alert" className="max-w-xs space-y-4 text-end text-xs text-danger">
          <p>
            {t(
              !relationshipAvailable
                ? 'profile.publicActions.relationshipUnavailable'
                : 'profile.publicActions.relationshipUnconfirmed',
            )}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="nx-btn-secondary px-8 text-xs"
          >
            {t('profile.publicActions.reloadRelationship')}
          </button>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="max-w-xs text-end text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
