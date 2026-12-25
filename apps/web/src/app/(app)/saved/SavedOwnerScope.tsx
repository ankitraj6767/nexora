'use client';

import { useRef, type ReactNode } from 'react';
import { useReactionViewer } from '@/app/_post/reactions';
import { useT } from '@/i18n/client';

/** Do not keep the previous account's private saved list visible across a shell account change. */
export function SavedOwnerScope({ viewerId, children }: { viewerId: string; children: ReactNode }) {
  const t = useT();
  const current = useReactionViewer();
  const retired = useRef(false);
  if (current !== viewerId) retired.current = true;
  if (current === viewerId && !retired.current) return children;
  return (
    <div role="alert" className="nx-card p-24 space-y-12 text-center">
      <p>{t('saved.statusUnavailable')}</p>
      <button type="button" className="nx-btn-secondary" onClick={() => window.location.reload()}>
        {t('saved.reviewSaved')}
      </button>
    </div>
  );
}
