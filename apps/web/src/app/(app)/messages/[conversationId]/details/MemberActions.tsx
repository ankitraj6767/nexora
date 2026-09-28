'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { promoteMember, removeMember } from '../../messaging-actions';

/**
 * Remove and promote, for one member of a group.
 *
 * <h2>Remove confirms; promote does not</h2>
 * Removing somebody is irreversible from their side and takes their access to the history with it — and
 * re-adding them does not give it back, because the server bounds history at each member's `joined_at`
 * precisely so that re-adding grants nothing retrospective. That is a consequence worth stating in the
 * confirmation, because an admin who removes somebody by accident cannot undo it by adding them again.
 *
 * Promote is not confirmed because it is additive and recoverable in practice: the promoted member gains
 * abilities, nothing is destroyed. It is worth noting there is deliberately **no demote** here — the
 * server offers none, so a "demote" button would be invented functionality.
 *
 * <h2>Why this is never rendered for an admin or for yourself</h2>
 * The server refuses both, and refuses them as `404`. The caller's own row uses "Leave" instead, which
 * lives in the settings block with its own explanation of what happens to the group afterwards.
 */
export function MemberActions({
  conversationId,
  memberId,
  memberName,
}: {
  conversationId: string;
  memberId: string;
  memberName: string;
}) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  function run(action: () => Promise<{ ok: boolean; error?: string }>) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (result.ok) {
        setConfirming(false);
        router.refresh();
      } else {
        setError(result.error ?? t('messages.actionFailed'));
      }
    });
  }

  if (confirming) {
    return (
      <div className="shrink-0 space-y-4 rounded-md border border-danger p-8">
        <p className="text-2xs text-text">
          {t('messages.removeMemberConfirm', { name: memberName })}
        </p>
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => run(() => removeMember(conversationId, memberId))}
            disabled={isPending}
            className="nx-btn-danger px-8 text-2xs"
          >
            {isPending ? t('messages.removing') : t('common.remove')}
          </button>
          <button
            type="button"
            onClick={() => setConfirming(false)}
            disabled={isPending}
            className="nx-btn-ghost px-8 text-2xs"
          >
            {t('common.cancel')}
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
    <div className="flex shrink-0 items-center gap-4">
      <button
        type="button"
        onClick={() => run(() => promoteMember(conversationId, memberId))}
        disabled={isPending}
        className="nx-btn-ghost px-8 text-2xs"
      >
        {isPending ? t('messages.working') : t('messages.makeAdmin')}
      </button>
      <button
        type="button"
        onClick={() => setConfirming(true)}
        disabled={isPending}
        // The accessible name names the person. "Remove" repeated down a roster of sixteen rows tells a
        // screen-reader user nothing about which row they are on.
        aria-label={t('messages.removeMemberLabel', { name: memberName })}
        className="nx-focusable rounded-sm px-8 text-2xs text-danger hover:underline"
      >
        {t('common.remove')}
      </button>
      {error ? (
        <p role="alert" className="text-2xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
