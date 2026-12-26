'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import {
  transferOwnership,
  type CommunityTransferScope,
} from '../../../communities/community-actions';

type OwnershipContext = {
  begin: () => boolean;
  release: () => void;
  retire: (confirmed: boolean, kind?: 'transfer' | 'member') => void;
};
const OwnershipContext = createContext<OwnershipContext | null>(null);
export function useCommunityRosterScope() {
  return useContext(OwnershipContext);
}

/** The old owner no longer has authoritative owner controls after a confirmed or uncertain transfer.
 * Remove the stale owner view, including roster, rather than leaving privileged controls mounted. */
export function CommunityOwnershipScope({
  communityId,
  slug,
  ownerViewerId,
  moderatorViewerId,
  children,
}: {
  communityId: string;
  slug: string;
  ownerViewerId?: string;
  moderatorViewerId?: string;
  children: ReactNode;
}) {
  const t = useT();
  const activeViewer = useReactionViewer();
  const [pending, setPending] = useState(false);
  const protectedViewerId = ownerViewerId ?? moderatorViewerId;
  const [retirement, setRetirement] = useState<{
    confirmed: boolean;
    kind: 'transfer' | 'member';
  } | null>(null);
  const lock = useRef(false),
    retired = useRef(false);
  const initial = useRef(JSON.stringify([communityId, slug, ownerViewerId, moderatorViewerId]));
  if (
    (protectedViewerId && activeViewer !== protectedViewerId) ||
    initial.current !== JSON.stringify([communityId, slug, ownerViewerId, moderatorViewerId])
  )
    retired.current = true;
  const begin = () => {
    if (!protectedViewerId || activeViewer !== protectedViewerId || lock.current || retired.current)
      return false;
    lock.current = true;
    setPending(true);
    return true;
  };
  const release = () => {
    if (!retired.current) {
      lock.current = false;
      setPending(false);
    }
  };
  const retire = (confirmed: boolean, kind: 'transfer' | 'member' = 'transfer') => {
    if (retired.current) return;
    retired.current = true;
    setPending(false);
    setRetirement({ confirmed, kind });
  };
  if (retired.current)
    return (
      <section className="nx-card p-16 space-y-8" role={retirement?.confirmed ? 'status' : 'alert'}>
        <p>
          {t(
            retirement?.kind === 'member'
              ? retirement.confirmed
                ? 'communityModeration.members.memberConfirmed'
                : 'communityModeration.members.memberUnconfirmed'
              : retirement
                ? retirement.confirmed
                  ? 'communityModeration.members.transferConfirmed'
                  : 'communityModeration.members.transferUnconfirmed'
                : 'common.genericError',
          )}
        </p>
        <a href={`/c/${slug}/members`} className="nx-btn-secondary">
          {t('communityModeration.members.reviewMembers')}
        </a>
      </section>
    );
  if (!protectedViewerId) return <>{children}</>;
  return (
    <OwnershipContext.Provider value={{ begin, release, retire }}>
      <fieldset disabled={pending} aria-busy={pending} className="min-w-0 w-full border-0 p-0">
        {children}
      </fieldset>
    </OwnershipContext.Provider>
  );
}

export function TransferOwnershipControl({
  scope,
  memberName,
}: {
  scope: CommunityTransferScope;
  memberName: string;
}) {
  const t = useT();
  const context = useContext(OwnershipContext);
  const activeViewer = useReactionViewer();
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const mounted = useRef(false),
    retired = useRef(false),
    locked = useRef(false);
  const initial = useRef(JSON.stringify(scope));
  if (activeViewer !== scope.expectedViewerId || initial.current !== JSON.stringify(scope))
    retired.current = true;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  if (retired.current || !context) return null;
  function submit() {
    if (
      !context ||
      retired.current ||
      locked.current ||
      confirmation.trim() !== `@${scope.targetHandle}` ||
      !context.begin()
    )
      return;
    locked.current = true;
    setPending(true);
    setError(null);
    void (async () => {
      try {
        const result = await transferOwnership(scope, confirmation);
        if (!mounted.current || retired.current) return;
        if (result.ok) {
          context.retire(true);
          try {
            window.location.assign(`/c/${scope.slug}/members`);
          } catch {
            /* Exact transfer confirmation remains represented. */
          }
        } else if (result.unconfirmed) {
          context.retire(false);
        } else {
          locked.current = false;
          context.release();
          setError(result.error ?? t('communities.actionFailed'));
        }
      } catch {
        if (mounted.current && !retired.current) context.retire(false);
      } finally {
        if (mounted.current && !retired.current) setPending(false);
      }
    })();
  }
  if (!open)
    return (
      <button
        type="button"
        className="nx-btn-secondary px-8 text-xs"
        aria-label={t('communityModeration.members.transferLabel', { name: memberName })}
        onClick={() => setOpen(true)}
      >
        {t('communityModeration.members.transfer')}
      </button>
    );
  return (
    <div className="w-full sm:max-w-sm space-y-8 rounded-md border border-warning p-12">
      <p className="text-sm text-text">
        {t('communityModeration.members.transferBody', {
          name: memberName,
          handle: scope.targetHandle,
        })}
      </p>
      <label htmlFor={`transfer-${scope.newOwnerId}`} className="nx-label text-xs">
        {t('communityModeration.members.transferType', { handle: scope.targetHandle })}
      </label>
      <input
        id={`transfer-${scope.newOwnerId}`}
        className="nx-input font-mono"
        value={confirmation}
        onChange={(event) => setConfirmation(event.target.value)}
        autoComplete="off"
        disabled={pending}
      />
      <div className="flex flex-wrap gap-4">
        <button
          type="button"
          className="nx-btn-danger"
          disabled={pending || confirmation.trim() !== `@${scope.targetHandle}`}
          onClick={submit}
        >
          {pending
            ? t('common.saving')
            : t('communityModeration.members.transferConfirm', { name: memberName })}
        </button>
        <button
          type="button"
          className="nx-btn-ghost"
          disabled={pending}
          onClick={() => {
            setOpen(false);
            setConfirmation('');
            setError(null);
          }}
        >
          {t('common.cancel')}
        </button>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
