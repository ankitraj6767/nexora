'use client';

import { useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import {
  acceptFriendRequest,
  approveFollowRequest,
  cancelFriendRequest,
  declineFriendRequest,
  rejectFollowRequest,
} from '../graph-actions';

/**
 * Accept / decline controls for one request row.
 *
 * <h2>Nothing here is optimistic</h2>
 * Each of these decides something about another person's access, and three of the four are
 * irreversible from this screen: a declined friend request cannot be re-sent by the other party for the
 * duration of the cooldown, and a rejected follow request is simply gone. Showing "Accepted" before the
 * server agrees would mean a failed request leaves somebody believing they had let a person in.
 *
 * On success the row removes itself rather than re-rendering — `revalidatePath` also runs server-side,
 * so the list is correct on the next navigation either way, but collapsing immediately is what makes a
 * tray of ten requests feel like it is being worked through.
 */

type Kind = 'friend-incoming' | 'friend-outgoing' | 'follow-incoming';

export function RequestActions({
  kind,
  /** `requestId` for a friend request, `followId` for a follow request. */
  id,
  handle,
}: {
  kind: Kind;
  id: string;
  handle?: string;
}) {
  const t = useT();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [uncertainId, setUncertainId] = useState<string | null>(null);
  const lock = useRef<string | null>(null);
  const uncertain = uncertainId === id;

  function run(
    action: () => Promise<{ ok: boolean; error?: string; code?: string }>,
    doneLabel: string,
  ) {
    if (lock.current === id) return;
    lock.current = id;
    setError(null);
    startTransition(async () => {
      let retainLock = false;
      try {
        const result = await action();
        if (result.ok) {
          retainLock = true;
          setDone(doneLabel);
        } else if (result.code === 'RELATIONSHIP_UNCONFIRMED') {
          retainLock = true;
          setUncertainId(id);
        } else {
          setError(result.error ?? t('requests.failed'));
        }
      } catch {
        retainLock = true;
        setUncertainId(id);
      } finally {
        if (!retainLock && lock.current === id) lock.current = null;
      }
    });
  }

  if (done) {
    return (
      <p aria-live="polite" className="text-xs text-text-muted">
        {done}
      </p>
    );
  }

  return (
    <div className="flex flex-col items-end gap-4">
      <div className="flex items-center gap-4">
        {kind === 'friend-incoming' ? (
          <>
            <button
              type="button"
              onClick={() => run(() => acceptFriendRequest(id, handle), t('requests.accepted'))}
              disabled={isPending || uncertain}
              className="nx-btn-primary px-12 text-xs"
            >
              {t('requests.accept')}
            </button>
            <button
              type="button"
              onClick={() => run(() => declineFriendRequest(id, handle), t('requests.declined'))}
              disabled={isPending || uncertain}
              className="nx-btn-secondary px-12 text-xs"
            >
              {t('requests.decline')}
            </button>
          </>
        ) : null}

        {kind === 'friend-outgoing' ? (
          <button
            type="button"
            onClick={() => run(() => cancelFriendRequest(id, handle), t('requests.withdrawn'))}
            disabled={isPending || uncertain}
            className="nx-btn-secondary px-12 text-xs"
          >
            {t('requests.withdraw')}
          </button>
        ) : null}

        {kind === 'follow-incoming' ? (
          <>
            <button
              type="button"
              onClick={() => run(() => approveFollowRequest(id), t('requests.approved'))}
              disabled={isPending || uncertain}
              className="nx-btn-primary px-12 text-xs"
            >
              {t('requests.approve')}
            </button>
            <button
              type="button"
              onClick={() => run(() => rejectFollowRequest(id), t('requests.declined'))}
              disabled={isPending || uncertain}
              className="nx-btn-secondary px-12 text-xs"
            >
              {t('requests.decline')}
            </button>
          </>
        ) : null}
      </div>

      {uncertain ? (
        <div role="alert" className="space-y-4 text-xs text-danger">
          <p>{t('requests.unconfirmed')}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="nx-btn-secondary px-12 text-xs"
          >
            {t('requests.reload')}
          </button>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
