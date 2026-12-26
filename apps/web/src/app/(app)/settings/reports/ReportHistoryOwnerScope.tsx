'use client';

import { useRef, type ReactNode } from 'react';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';

/** A previous account's private report history must not survive a shell account transition. */
export function ReportHistoryOwnerScope({
  viewerId,
  children,
}: {
  viewerId: string;
  children: ReactNode;
}) {
  const t = useT();
  const viewer = useReactionViewer();
  const retired = useRef(false);
  if (viewer !== viewerId) retired.current = true;
  return viewer === viewerId && !retired.current ? (
    children
  ) : (
    <div role="alert" className="nx-card p-24">
      <p className="text-sm text-text">{t('reportHistory.loadError')}</p>
      <a href="/settings/reports" className="nx-btn-secondary mt-12">
        {t('common.retry')}
      </a>
    </div>
  );
}
