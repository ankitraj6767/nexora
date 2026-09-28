'use client';

import { useState, useTransition } from 'react';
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

  function run(action: () => Promise<{ ok: boolean; error?: string }>, doneLabel: string) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (result.ok) {
        setDone(doneLabel);
      } else {
        setError(result.error ?? t('requests.failed'));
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
              disabled={isPending}
              className="nx-btn-primary px-12 text-xs"
            >
              {t('requests.accept')}
            </button>
            <button
              type="button"
              onClick={() => run(() => declineFriendRequest(id, handle), t('requests.declined'))}
              disabled={isPending}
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
            disabled={isPending}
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
              disabled={isPending}
              className="nx-btn-primary px-12 text-xs"
            >
              {t('requests.approve')}
            </button>
            <button
              type="button"
              onClick={() => run(() => rejectFollowRequest(id), t('requests.declined'))}
              disabled={isPending}
              className="nx-btn-secondary px-12 text-xs"
            >
              {t('requests.decline')}
            </button>
          </>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
