'use client';
import { createContext, useContext, useRef, useState, type ReactNode } from 'react';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import type { ModerationScope } from '@/lib/community-moderation-receipt';
type Controls = { begin: () => boolean; release: () => void; settle: (confirmed: boolean) => void };
const Context = createContext<Controls | null>(null);
export function useAnnouncementScope() {
  return useContext(Context);
}
export function CommunityAnnouncementScope({
  scope,
  children,
}: {
  scope?: ModerationScope;
  children: ReactNode;
}) {
  const t = useT(),
    actor = useReactionViewer();
  const [pending, setPending] = useState(false),
    [result, setResult] = useState<'confirmed' | 'unknown' | null>(null);
  const initial = useRef(JSON.stringify(scope ?? null)),
    retired = useRef(false),
    locked = useRef(false),
    terminal = useRef(false);
  if ((scope && actor !== scope.viewerId) || initial.current !== JSON.stringify(scope ?? null))
    retired.current = true;
  const begin = () => {
    if (!scope || retired.current || locked.current || terminal.current) return false;
    locked.current = true;
    setPending(true);
    return true;
  };
  const release = () => {
    if (!retired.current && !terminal.current) {
      locked.current = false;
      setPending(false);
    }
  };
  const settle = (confirmed: boolean) => {
    if (retired.current || terminal.current) return;
    terminal.current = true;
    setPending(false);
    setResult(confirmed ? 'confirmed' : 'unknown');
  };
  const controls = useRef({ begin, release, settle });
  if (retired.current)
    return (
      <p role="alert" className="nx-card p-16">
        {t('common.genericError')}
      </p>
    );
  if (!scope) return <>{children}</>;
  const review = (
    <a
      href={`/c/${scope.slug}#announcements-heading`}
      target="_blank"
      rel="noopener noreferrer"
      className="nx-btn-secondary"
    >
      {t('communities.announcements.reviewCurrent')}
    </a>
  );
  if (result === 'confirmed')
    return (
      <section role="status" className="nx-card p-16 space-y-8">
        <p>{t('communities.announcements.confirmed')}</p>
        {review}
      </section>
    );
  return (
    <Context.Provider value={controls.current}>
      {result === 'unknown' ? (
        <div role="alert" className="nx-card p-16 space-y-8">
          <p>{t('communities.announcements.unconfirmed')}</p>
          {review}
        </div>
      ) : null}
      <fieldset
        disabled={pending || result === 'unknown'}
        aria-busy={pending}
        className="min-w-0 w-full border-0 p-0"
      >
        {children}
      </fieldset>
    </Context.Provider>
  );
}
