'use client';
import { createContext, useContext, useRef, useState, type ReactNode } from 'react';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import type { ModerationScope } from '@/lib/community-moderation-receipt';
type Controls = { begin: () => boolean; release: () => void; retire: (confirmed: boolean) => void };
const Context = createContext<Controls | null>(null);
export function useModerationScope() {
  return useContext(Context);
}
export function CommunityModerationScope({
  scope,
  children,
}: {
  scope: ModerationScope;
  children: ReactNode;
}) {
  const t = useT(),
    viewer = useReactionViewer();
  const initial = useRef(JSON.stringify(scope)),
    retired = useRef(false),
    lock = useRef(false);
  const [pending, setPending] = useState(false),
    [result, setResult] = useState<'confirmed' | 'unknown' | null>(null);
  if (viewer !== scope.viewerId || initial.current !== JSON.stringify(scope))
    retired.current = true;
  const begin = () => {
    if (retired.current || lock.current) return false;
    lock.current = true;
    setPending(true);
    return true;
  };
  const release = () => {
    if (!retired.current) {
      lock.current = false;
      setPending(false);
    }
  };
  const retire = (confirmed: boolean) => {
    if (retired.current) return;
    retired.current = true;
    setPending(false);
    setResult(confirmed ? 'confirmed' : 'unknown');
  };
  const controls = useRef({ begin, release, retire });
  if (retired.current)
    return (
      <section
        role={result === 'confirmed' ? 'status' : 'alert'}
        className="nx-card p-16 space-y-8"
      >
        <p>
          {t(
            result === 'confirmed'
              ? 'communityModeration.decisionConfirmed'
              : result === 'unknown'
                ? 'communityModeration.decisionUnconfirmed'
                : 'common.genericError',
          )}
        </p>
        <a href={`/c/${scope.slug}/moderation`} className="nx-btn-secondary">
          {t('communityModeration.reviewModeration')}
        </a>
      </section>
    );
  return (
    <Context.Provider value={controls.current}>
      <fieldset disabled={pending} aria-busy={pending} className="min-w-0 w-full border-0 p-0">
        {children}
      </fieldset>
    </Context.Provider>
  );
}
