'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { withdrawJoinRequest } from '../community-actions';

/**
 * Withdraws the caller's own pending join request.
 *
 * Not confirmed, and that is the right call here: withdrawing is reversible — a denial is not a permanent bar and
 * neither is a withdrawal, so the person can ask again. Friction on a reversible action the user initiated is
 * friction for nothing.
 *
 * This is also the only place the control can live. `CommunityView.viewerRequestPending` reports *that* a request
 * exists but carries no request id, and the id is what the withdraw endpoint takes — so the community page can
 * show "waiting" and cannot offer this, while this list has the id for every row.
 */
export function WithdrawRequestButton({ requestId }: { requestId: string }) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  return (
    <div className="shrink-0 text-end">
      <button
        type="button"
        onClick={() => {
          setError(null);
          startTransition(async () => {
            const result = await withdrawJoinRequest(requestId);
            if (result.ok) {
              router.refresh();
            } else {
              setError(result.error ?? t('communities.actionFailed'));
            }
          });
        }}
        disabled={isPending}
        className="nx-btn-ghost px-12 text-xs"
      >
        {isPending ? t('communities.invites.withdrawing') : t('communities.invites.withdraw')}
      </button>
      {error ? (
        <p role="alert" className="text-2xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
