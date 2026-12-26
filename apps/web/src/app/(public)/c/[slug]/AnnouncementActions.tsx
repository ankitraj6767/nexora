'use client';
import { useEffect, useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import { removeAnnouncement } from '@/app/(app)/communities/community-announcement-actions';
import type { ModerationScope } from '@/lib/community-moderation-receipt';
import type { AnnouncementSelection } from '@/lib/community-announcement-receipt';
import { useAnnouncementScope } from './AnnouncementScope';

export function AnnouncementActions({
  scope,
  selected,
}: {
  scope: ModerationScope;
  selected: AnnouncementSelection;
}) {
  const t = useT(),
    actor = useReactionViewer(),
    context = useAnnouncementScope();
  const [confirming, setConfirming] = useState(false),
    [error, setError] = useState<string | null>(null),
    [pending, setPending] = useState(false);
  const first = useRef(JSON.stringify([scope, selected])),
    retired = useRef(false),
    lock = useRef(false),
    mounted = useRef(false);
  if (actor !== scope.viewerId || first.current !== JSON.stringify([scope, selected]))
    retired.current = true;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  if (retired.current || !context) return null;
  function submit() {
    if (!context || retired.current || lock.current || !confirming || !context.begin()) return;
    lock.current = true;
    setPending(true);
    setError(null);
    void (async () => {
      try {
        const result = await removeAnnouncement(scope, selected);
        if (!mounted.current || retired.current) return;
        if (result.ok) {
          context.settle(true);
          try {
            window.location.reload();
          } catch {
            /* exact removal stays confirmed */
          }
        } else if (result.unconfirmed) context.settle(false);
        else {
          lock.current = false;
          context.release();
          setError(result.error ?? t('communities.actionFailed'));
        }
      } catch {
        if (mounted.current && !retired.current) context.settle(false);
      } finally {
        if (mounted.current && !retired.current) setPending(false);
      }
    })();
  }
  return confirming ? (
    <div className="mt-8 space-y-4 rounded-md border border-danger p-8">
      <p className="text-2xs text-text">{t('communities.announcements.removeConfirm')}</p>
      <div className="flex flex-wrap items-center gap-4">
        <button
          type="button"
          onClick={submit}
          disabled={pending}
          className="nx-btn-danger px-8 text-2xs"
        >
          {pending ? t('communityManage.rules.removing') : t('common.remove')}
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
      className="nx-focusable mt-8 rounded-sm text-2xs text-danger hover:underline"
    >
      {t('common.remove')}
    </button>
  );
}
