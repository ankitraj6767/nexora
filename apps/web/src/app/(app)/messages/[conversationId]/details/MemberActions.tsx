'use client';

import { useRef, useState, useTransition } from 'react';
import { GroupReceiptLink } from './GroupReceiptLink';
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
 * The server refuses both: removing an admin is forbidden, and the caller's own row uses "Leave" instead, which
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
  const started = useRef(false);
  const [decision, setDecision] = useState<'confirmed' | 'unknown' | null>(null);
  const detailsHref = `/messages/${encodeURIComponent(conversationId)}/details`;

  function run(action: () => Promise<{ ok: boolean; error?: string; code?: string }>) {
    if (started.current || isPending) return;
    started.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result = await action();
        if (result.ok) {
          setDecision('confirmed');
          return;
        }
        if (result.code === 'GROUP_MUTATION_UNCONFIRMED') {
          setDecision('unknown');
          return;
        }
        started.current = false;
        setError(result.error ?? t('messages.actionFailed'));
      } catch {
        setDecision('unknown');
      }
    });
  }

  if (decision)
    return (
      <div className="w-full min-w-0 space-y-4 sm:w-auto sm:max-w-[60%]">
        {decision === 'unknown' ? (
          <p role="alert" className="text-xs text-danger">
            {t('messages.groupMutationUnconfirmed')}
          </p>
        ) : null}
        <GroupReceiptLink
          href={detailsHref}
          label={t('messages.reviewGroupDetails')}
          auto={decision === 'confirmed'}
        />
      </div>
    );

  if (confirming) {
    return (
      <div className="w-full min-w-0 space-y-4 rounded-md border border-danger p-8 sm:w-auto sm:max-w-[60%]">
        <p className="text-2xs text-text">
          {t('messages.removeMemberConfirm', { name: memberName })}
        </p>
        <div className="flex flex-wrap items-center gap-4">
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
    <div className="flex w-full min-w-0 flex-wrap items-center gap-4 sm:w-auto sm:max-w-[60%]">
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
