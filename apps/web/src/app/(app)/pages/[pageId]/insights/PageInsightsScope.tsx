'use client';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useReactionViewer } from '@/app/_post/reactions';
import { useT } from '@/i18n/client';
import type { PageInsightsScope as Scope } from '@/lib/page-insights-receipt';
import type { PageReconcileReceipt } from '@/lib/types';
type Controls = {
  ready: boolean;
  begin: () => boolean;
  release: () => void;
  settle: (receipt: PageReconcileReceipt | null) => void;
};
const Context = createContext<Controls | null>(null);
export function usePageInsightsControls() {
  return useContext(Context);
}
export function PageInsightsScope({ scope, children }: { scope: Scope; children: ReactNode }) {
  const t = useT(),
    actor = useReactionViewer(),
    initial = useRef(JSON.stringify(scope)),
    retired = useRef(false),
    lock = useRef(false),
    mounted = useRef(false);
  const [ready, setReady] = useState(false),
    [pending, setPending] = useState(false),
    [result, setResult] = useState<
      { kind: 'confirmed'; receipt: PageReconcileReceipt } | { kind: 'unknown' } | null
    >(null);
  if (actor !== scope.viewerId || initial.current !== JSON.stringify(scope)) retired.current = true;
  useEffect(() => {
    mounted.current = true;
    setReady(true);
    return () => {
      mounted.current = false;
    };
  }, []);
  const begin = () => {
    if (scope.role !== 'ADMIN' || !mounted.current || retired.current || lock.current) return false;
    lock.current = true;
    setPending(true);
    return true;
  };
  const release = () => {
    if (mounted.current && !retired.current) {
      lock.current = false;
      setPending(false);
    }
  };
  const settle = (receipt: PageReconcileReceipt | null) => {
    if (!mounted.current || retired.current) return;
    retired.current = true;
    setPending(false);
    setResult(receipt ? { kind: 'confirmed', receipt } : { kind: 'unknown' });
  };
  if (retired.current) {
    if (actor !== scope.viewerId || initial.current !== JSON.stringify(scope)) return null;
    return (
      <section
        role={result?.kind === 'confirmed' ? 'status' : 'alert'}
        className="nx-card p-16 space-y-8"
      >
        <p>
          {result?.kind === 'confirmed'
            ? result.receipt.alreadyCorrect
              ? t('pages.insights.reconcileOk')
              : t('pages.insights.reconcileFixed', { count: Math.abs(result.receipt.drift) })
            : t('pages.insights.reconcileUnconfirmed')}
        </p>
        <a href={`/pages/${scope.pageId}/insights?days=${scope.days}`} className="nx-btn-secondary">
          {t('pages.insights.reviewInsights')}
        </a>
      </section>
    );
  }
  return (
    <Context.Provider value={{ ready, begin, release, settle }}>
      <div aria-busy={pending} className="space-y-24">
        {children}
      </div>
    </Context.Provider>
  );
}
