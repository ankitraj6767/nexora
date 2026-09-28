'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { unbanMember } from '../../../communities/community-actions';

/**
 * Lifting a ban.
 *
 * Confirmed, and the confirmation exists to correct a specific wrong expectation: lifting a ban does **not** put
 * the person back in the community, and they are **not** told it was lifted. Both are deliberate server behaviour
 * — rejoining is their decision, and silently re-admitting somebody would put them back somewhere they may no
 * longer want to be. A moderator who expects "unban" to mean "restore" would otherwise conclude it had failed.
 */
export function UnbanButton({
  communityId,
  slug,
  userId,
  subjectName,
}: {
  communityId: string;
  slug: string;
  userId: string;
  subjectName: string;
}) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  if (confirming) {
    return (
      <div className="shrink-0 space-y-4 rounded-md border border-border p-8 text-end">
        <p className="text-2xs text-text">
          {t('communityModeration.unban.confirm', { name: subjectName })}
        </p>
        <div className="flex items-center justify-end gap-4">
          <button
            type="button"
            onClick={() => {
              setError(null);
              startTransition(async () => {
                const result = await unbanMember(communityId, slug, userId);
                if (result.ok) {
                  setConfirming(false);
                  router.refresh();
                } else {
                  setError(result.error ?? t('communities.actionFailed'));
                }
              });
            }}
            disabled={isPending}
            className="nx-btn-secondary px-8 text-2xs"
          >
            {isPending
              ? t('communityModeration.unban.lifting')
              : t('communityModeration.unban.lift')}
          </button>
          <button
            type="button"
            onClick={() => setConfirming(false)}
            disabled={isPending}
            className="nx-btn-ghost px-8 text-2xs"
          >
            {t('communities.keep')}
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
    <button
      type="button"
      onClick={() => setConfirming(true)}
      aria-label={t('communityModeration.unban.label', { name: subjectName })}
      className="nx-btn-ghost shrink-0 px-8 text-2xs"
    >
      {t('communityModeration.unban.lift')}
    </button>
  );
}
