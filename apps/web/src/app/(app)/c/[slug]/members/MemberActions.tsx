'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { CommunityRole } from '@/lib/types';
import { useT } from '@/i18n/client';
import { assignRole, banMember, removeMember } from '../../../communities/community-actions';

/**
 * Per-member moderation: promote, demote, remove, ban.
 *
 * <h2>Remove and ban are different actions and are presented as such</h2>
 * Removal clears somebody out without permanently excluding them; a ban stops them coming back. The server keeps
 * them separate specifically so a community can correct a mistake without every removal being maximal, and
 * collapsing them into one "kick" control here would throw that away.
 *
 * Both are confirmed, and the ban confirmation says what it does that removal does not — including that lifting a
 * ban later will not put the person back, because rejoining is their decision.
 *
 * <h2>There is no demote-to-owner and no promote-to-owner</h2>
 * The role endpoint refuses `OWNER` outright: assigning it would leave two rows claiming ownership while the
 * `owner_id` column named one of them, which the owner gate then refuses for *both*. Ownership moves through its
 * separate confirmed transfer control on this members page, and this component only ever sends `MEMBER` or `MODERATOR`.
 */
export function MemberActions({
  communityId,
  slug,
  memberId,
  memberName,
  role,
  canAssignRoles,
}: {
  communityId: string;
  slug: string;
  memberId: string;
  memberName: string;
  role: CommunityRole;
  /** Owner only. Promote and demote are owner actions; remove and ban are moderator actions. */
  canAssignRoles: boolean;
}) {
  const t = useT();
  const [mode, setMode] = useState<'idle' | 'remove' | 'ban'>('idle');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  function run(action: () => Promise<{ ok: boolean; error?: string }>) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (result.ok) {
        setMode('idle');
        setReason('');
        router.refresh();
      } else {
        setError(result.error ?? t('communities.actionFailed'));
      }
    });
  }

  if (mode !== 'idle') {
    const banning = mode === 'ban';
    return (
      <div className="w-full shrink-0 space-y-8 rounded-md border border-danger p-12 sm:w-auto sm:max-w-sm">
        <p className="text-2xs text-text">
          {banning
            ? t('communityModeration.members.banConfirm', { name: memberName })
            : t('communityModeration.members.removeConfirm', { name: memberName })}
        </p>

        <div>
          <label htmlFor={`reason-${memberId}`} className="nx-label text-2xs">
            {t('communityModeration.members.reason')}
          </label>
          <input
            id={`reason-${memberId}`}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={500}
            aria-describedby={`reason-hint-${memberId}`}
            className="nx-input text-xs"
          />
          {/*
            Stated because it changes what somebody writes. The reason is a note between co-moderators and is
            never shown to the subject, so it can be candid — and it must not be written as a message to them.
          */}
          <p id={`reason-hint-${memberId}`} className="mt-4 text-2xs text-text-subtle">
            {t('communityModeration.members.reasonHint', { name: memberName })}
          </p>
        </div>

        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() =>
              run(() =>
                banning
                  ? banMember(communityId, slug, memberId, reason)
                  : removeMember(communityId, slug, memberId, reason),
              )
            }
            disabled={isPending}
            className="nx-btn-danger px-12 text-xs"
          >
            {isPending
              ? t('communityModeration.members.working')
              : banning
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
            disabled={isPending}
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
  }

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-4">
      {canAssignRoles ? (
        <button
          type="button"
          onClick={() =>
            run(() =>
              assignRole(
                communityId,
                slug,
                memberId,
                role === 'MODERATOR' ? 'MEMBER' : 'MODERATOR',
              ),
            )
          }
          disabled={isPending}
          className="nx-btn-ghost px-8 text-2xs"
        >
          {role === 'MODERATOR'
            ? t('communityModeration.members.makeMember')
            : t('communityModeration.members.makeModerator')}
        </button>
      ) : null}

      <button
        type="button"
        onClick={() => setMode('remove')}
        disabled={isPending}
        aria-label={t('communityModeration.members.removeLabel', { name: memberName })}
        className="nx-focusable rounded-sm px-8 text-2xs text-text-muted hover:text-text"
      >
        {t('common.remove')}
      </button>
      <button
        type="button"
        onClick={() => setMode('ban')}
        disabled={isPending}
        aria-label={t('communityModeration.members.banLabel', { name: memberName })}
        className="nx-focusable rounded-sm px-8 text-2xs text-danger hover:underline"
      >
        {t('communityModeration.members.ban')}
      </button>

      {error ? (
        <p role="alert" className="text-2xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
