'use client';
import { useRef, type ReactNode } from 'react';
import { useReactionViewer } from '@/app/_post/reactions';
import { useLocale } from '@/i18n/client';
/** A prior authenticated route payload never remains visible in a different shell session. */
export function StoryRouteScope({ owner, children }: { owner: string; children: ReactNode }) {
  const { t } = useLocale();
  const active = useReactionViewer();
  const original = useRef(owner),
    wasCurrent = useRef(active === owner),
    retired = useRef(false);
  if (
    original.current !== owner ||
    (active !== undefined && active !== owner) ||
    (wasCurrent.current && active !== owner)
  )
    retired.current = true;
  if (!retired.current && active === owner) wasCurrent.current = true;
  if (retired.current || active !== owner)
    return (
      <p role="alert" className="nx-card p-24 text-center">
        {t('stories.storyScopeChanged')}
      </p>
    );
  return <>{children}</>;
}
