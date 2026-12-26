'use client';

import { useEffect, useRef, useState } from 'react';
import type { CommunityView } from '@/lib/types';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import { useCommunityManageScope } from './CommunityManageScope';
import { closeCommunity } from '../../../communities/community-actions';

/**
 * Closing the community. Owner only.
 *
 * <h2>Typing the slug to confirm</h2>
 * The heaviest confirmation in this app, and it is proportionate: closing a community removes it for every member
 * at once, and nothing on this screen can undo it. A single "are you sure" is too easy to click past when it sits
 * beneath a form somebody has just been editing.
 *
 * <h2>The copy corrects a specific wrong expectation</h2>
 * "Delete" usually implies the name becomes available again. Here it does not — the slug is never released,
 * because reusing it would let somebody claim the address of a community people already hold links to. An owner
 * who closes a community intending to recreate it under the same address needs to know that before, not after.
 *
 * Ownership transfer is deliberately **not** here. It is not destructive and it is the recommended alternative to
 * closing, so putting it inside a danger zone would frame the safe option as the dangerous one. It lives on the
 * members page, where the list of people who could receive it already is.
 */
export function DangerZone({
  community,
  viewerId,
}: {
  community: CommunityView;
  viewerId: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isPending, setPending] = useState(false);
  const context = useCommunityManageScope();
  const activeViewer = useReactionViewer();
  const initial = useRef(JSON.stringify([community.id, community.slug, viewerId]));
  const lock = useRef(false),
    mounted = useRef(false),
    retired = useRef(false);
  if (
    activeViewer !== viewerId ||
    community.ownerId !== viewerId ||
    community.viewerRole !== 'OWNER' ||
    initial.current !== JSON.stringify([community.id, community.slug, viewerId])
  )
    retired.current = true;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const matches = confirmation.trim() === community.slug;
  if (retired.current || !context) return null;
  function close() {
    if (!context || !matches || retired.current || lock.current || !context.begin()) return;
    lock.current = true;
    setPending(true);
    setError(null);
    void (async () => {
      try {
        const result = await closeCommunity(
          { communityId: community.id, slug: community.slug, viewerId },
          confirmation,
        );
        if (!mounted.current || retired.current) return;
        if (result.ok) {
          context.retire(true);
          try {
            window.location.assign('/communities#mine-heading');
          } catch {
            /* Confirmed closure remains represented. */
          }
        } else if (result.unconfirmed) {
          context.retire(false);
        } else {
          lock.current = false;
          context.release();
          setError(result.error ?? t('communityManage.danger.error'));
        }
      } catch {
        if (mounted.current && !retired.current) context.retire(false);
      } finally {
        if (mounted.current && !retired.current) setPending(false);
      }
    })();
  }
  return (
    <section aria-labelledby="danger-heading" className="nx-card border-danger p-16">
      <h2 id="danger-heading" className="text-base font-semibold text-text">
        {t('communityManage.danger.title')}
      </h2>
      <p className="mt-4 text-xs text-text-muted">
        {t('communityManage.danger.bodyBefore')} <strong>@{community.slug}</strong>{' '}
        {t('communityManage.danger.bodyAfter')}
      </p>
      {!community.quarantined ? (
        <p className="mt-4 text-xs text-text-muted">{t('communityManage.danger.transferHint')}</p>
      ) : null}

      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="nx-btn-secondary mt-16 text-danger"
        >
          {t('communityManage.danger.open')}
        </button>
      ) : (
        <div className="mt-16 space-y-8 rounded-md border border-danger p-12">
          <label htmlFor="close-confirm" className="nx-label">
            {t('communityManage.danger.typeBefore')}{' '}
            <span className="font-mono">{community.slug}</span>{' '}
            {t('communityManage.danger.typeAfter')}
          </label>
          <input
            id="close-confirm"
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
            autoComplete="off"
            disabled={isPending}
            className="nx-input"
          />
          <div className="flex flex-wrap items-center gap-8">
            <button
              type="button"
              onClick={close}
              disabled={isPending || !matches}
              className="nx-btn-danger"
            >
              {isPending
                ? t('communityManage.danger.closing')
                : t('communityManage.danger.confirm', { name: community.name })}
            </button>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setConfirmation('');
                setError(null);
              }}
              disabled={isPending}
              className="nx-btn-ghost"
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
      )}
    </section>
  );
}
