'use client';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useReactionViewer } from '@/app/_post/reactions';
import { useT } from '@/i18n/client';
import type { PageRoleScope } from '@/lib/page-role-receipt';
type Controls = {
  ready: boolean;
  begin: () => boolean;
  release: () => void;
  retire: (confirmed: boolean, kind?: 'role' | 'transfer') => void;
};
const Context = createContext<Controls | null>(null);
export function usePageRoleControls() {
  return useContext(Context);
}
export function PageRoleControlsScope({
  scope,
  children,
}: {
  scope: PageRoleScope;
  children: ReactNode;
}) {
  const t = useT(),
    active = useReactionViewer(),
    initial = useRef(JSON.stringify(scope)),
    retired = useRef(false),
    lock = useRef(false),
    mounted = useRef(false);
  const [ready, setReady] = useState(false),
    [pending, setPending] = useState(false),
    [result, setResult] = useState<{ kind: 'role' | 'transfer'; confirmed: boolean } | null>(null);
  if (active !== scope.viewerId || initial.current !== JSON.stringify(scope))
    retired.current = true;
  useEffect(() => {
    mounted.current = true;
    setReady(true);
    return () => {
      mounted.current = false;
    };
  }, []);
  const begin = () => {
    if (!mounted.current || retired.current || lock.current) return false;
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
  const retire = (confirmed: boolean, kind: 'role' | 'transfer' = 'role') => {
    if (!mounted.current || retired.current) return;
    retired.current = true;
    setPending(false);
    setResult({ kind, confirmed });
  };
  if (retired.current)
    return (
      <section role={result?.confirmed ? 'status' : 'alert'} className="nx-card p-16 space-y-8">
        <p>
          {t(
            result?.kind === 'transfer'
              ? result.confirmed
                ? 'pages.roles.transferConfirmed'
                : 'pages.roles.transferUnconfirmed'
              : result
                ? result.confirmed
                  ? 'pages.roles.confirmed'
                  : 'pages.roles.unconfirmed'
                : 'pages.roles.loadError',
          )}
        </p>
        <a href={`/pages/${scope.pageId}/roles`} className="nx-btn-secondary">
          {t('pages.roles.reviewRoles')}
        </a>
      </section>
    );
  return (
    <Context.Provider value={{ ready, begin, release, retire }}>
      <fieldset
        disabled={!ready || pending}
        aria-busy={pending}
        className="min-w-0 w-full border-0 p-0 space-y-24"
      >
        {children}
      </fieldset>
    </Context.Provider>
  );
}
