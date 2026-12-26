'use client';

import { useEffect, useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import { mutateCommunityMember } from '../../../communities/community-member-actions';
import { type MemberScope, type MemberCommand } from '@/lib/community-member-receipt';
import { useCommunityRosterScope } from './TransferOwnershipControl';

/** Current roster selection only. Native role, removal, and ban receipts are separate decisions.
 * No old rank/cross-actor authority survives a confirmed or unknown mutation. */
export function MemberActions({ scope, memberName }: { scope: MemberScope; memberName: string }) {
  const t = useT(),
    active = useReactionViewer(),
    context = useCommunityRosterScope();
  const [mode, setMode] = useState<'idle' | 'remove' | 'ban' | 'role'>('idle'),
    [reason, setReason] = useState(''),
    [error, setError] = useState<string | null>(null),
    [pending, setPending] = useState(false);
  const initial = useRef(JSON.stringify(scope)),
    retired = useRef(false),
    lock = useRef(false),
    mounted = useRef(false);
  if (active !== scope.viewerId || initial.current !== JSON.stringify(scope))
    retired.current = true;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  if (retired.current || !context) return null;
  const nextRole = scope.memberRole === 'MODERATOR' ? 'MEMBER' : 'MODERATOR';
  function submit() {
    if (!context || mode === 'idle' || lock.current || retired.current || !context.begin()) return;
    const command: MemberCommand =
      mode === 'role' ? { kind: 'role', role: nextRole } : { kind: mode, reason };
    lock.current = true;
    setPending(true);
    setError(null);
    void (async () => {
      try {
        const result = await mutateCommunityMember(scope, command);
        if (!mounted.current || retired.current) return;
        if (result.ok) {
          context.retire(true, 'member');
          try {
            window.location.assign(`/c/${scope.slug}/members`);
          } catch {
            /* Exact receipt remains represented. */
          }
        } else if (result.unconfirmed) {
          context.retire(false, 'member');
        } else {
          lock.current = false;
          context.release();
          setError(result.error ?? t('communities.actionFailed'));
        }
      } catch {
        if (mounted.current && !retired.current) context.retire(false, 'member');
      } finally {
        if (mounted.current && !retired.current) setPending(false);
      }
    })();
  }
  const roleLabel =
    nextRole === 'MEMBER'
      ? t('communityModeration.members.makeMember')
      : t('communityModeration.members.makeModerator');
  if (mode !== 'idle')
    return (
      <div className="w-full shrink-0 space-y-8 rounded-md border border-border p-12 sm:w-auto sm:max-w-sm">
        <p className="text-2xs text-text">
          {mode === 'role'
            ? t(
                nextRole === 'MEMBER'
                  ? 'communityModeration.members.demoteConfirm'
                  : 'communityModeration.members.promoteConfirm',
                { name: memberName },
              )
            : mode === 'ban'
              ? t('communityModeration.members.banConfirm', { name: memberName })
              : t('communityModeration.members.removeConfirm', { name: memberName })}
        </p>
        {mode !== 'role' ? (
          <div>
            <label htmlFor={`reason-${scope.memberId}`} className="nx-label text-2xs">
              {t('communityModeration.members.reason')}
            </label>
            <input
              id={`reason-${scope.memberId}`}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={500}
              disabled={pending}
              aria-describedby={`reason-hint-${scope.memberId}`}
              className="nx-input text-xs"
            />
            <p id={`reason-hint-${scope.memberId}`} className="mt-4 text-2xs text-text-subtle">
              {t('communityModeration.members.reasonHint', { name: memberName })}
            </p>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-4">
          <button
            type="button"
            onClick={submit}
            disabled={pending}
            className={
              mode === 'role' ? 'nx-btn-secondary px-12 text-xs' : 'nx-btn-danger px-12 text-xs'
            }
          >
            {pending
              ? t('communityModeration.members.working')
              : mode === 'role'
                ? roleLabel
                : mode === 'ban'
                  ? t('communityModeration.members.ban')
                  : t('common.remove')}
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('idle');
              setReason('');
              setError(null);
            }}
            disabled={pending}
            className="nx-btn-ghost px-12 text-xs"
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
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-4">
      {scope.viewerRole === 'OWNER' ? (
        <button
          type="button"
          onClick={() => setMode('role')}
          className="nx-btn-ghost px-8 text-2xs"
        >
          {roleLabel}
        </button>
      ) : null}
      <button
        type="button"
        onClick={() => setMode('remove')}
        aria-label={t('communityModeration.members.removeLabel', { name: memberName })}
        className="nx-focusable rounded-sm px-8 text-2xs text-text-muted"
      >
        {t('common.remove')}
      </button>
      <button
        type="button"
        onClick={() => setMode('ban')}
        aria-label={t('communityModeration.members.banLabel', { name: memberName })}
        className="nx-focusable rounded-sm px-8 text-2xs text-danger"
      >
        {t('communityModeration.members.ban')}
      </button>
    </div>
  );
}
