'use client';
import { useEffect, useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import { unbanMember } from '../../../communities/community-moderation-actions';
import type { UnbanScope } from '@/lib/community-moderation-receipt';
import { useModerationScope } from './ModerationScope';

export function UnbanButton({ scope, subjectName }: { scope: UnbanScope; subjectName: string }) {
  const t = useT(),
    viewer = useReactionViewer(),
    context = useModerationScope();
  const [confirming, setConfirming] = useState(false),
    [pending, setPending] = useState(false),
    [error, setError] = useState<string | null>(null);
  const initial = useRef(JSON.stringify(scope)),
    retired = useRef(false),
    locked = useRef(false),
    mounted = useRef(false);
  if (viewer !== scope.viewerId || initial.current !== JSON.stringify(scope))
    retired.current = true;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  if (retired.current || !context) return null;
  function submit() {
    if (!context || locked.current || retired.current || !context.begin()) return;
    const href = window.location.href;
    locked.current = true;
    setPending(true);
    setError(null);
    void (async () => {
      try {
        const result = await unbanMember(scope);
        if (!mounted.current || retired.current) {
          context.release();
          return;
        }
        if (window.location.href !== href) {
          context.retire(false);
          return;
        }
        if (result.ok) {
          context.retire(true);
          try {
            window.location.reload();
          } catch {
            /* confirmed */
          }
        } else if (result.unconfirmed) context.retire(false);
        else {
          locked.current = false;
          context.release();
          setError(result.error ?? t('communities.actionFailed'));
        }
      } catch {
        if (mounted.current && !retired.current && window.location.href === href)
          context.retire(false);
        else context.release();
      } finally {
        if (mounted.current && !retired.current) setPending(false);
      }
    })();
  }
  return confirming ? (
    <div className="w-full sm:w-auto shrink-0 space-y-4 rounded-md border border-border p-8 sm:text-end">
      <p className="text-2xs text-text">
        {t('communityModeration.unban.confirm', { name: subjectName })}
      </p>
      <div className="flex flex-wrap items-center gap-4">
        <button
          type="button"
          onClick={submit}
          disabled={pending}
          className="nx-btn-secondary px-8 text-2xs"
        >
          {pending ? t('communityModeration.unban.lifting') : t('communityModeration.unban.lift')}
        </button>
        <button
          type="button"
          onClick={() => setConfirming(false)}
          disabled={pending}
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
  ) : (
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
