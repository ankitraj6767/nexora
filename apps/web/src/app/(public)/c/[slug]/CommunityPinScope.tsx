'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import type { ModerationScope } from '@/lib/community-moderation-receipt';
import { pinExpectationMet, type PinExpectation } from '@/lib/community-pin-receipt';

type Controls = {
  begin: (postId: string, pinned: boolean) => boolean;
  release: () => void;
  settle: (expectation: PinExpectation | null) => void;
};
type Result =
  | { kind: 'unknown' }
  | { kind: 'confirmed'; expectation: PinExpectation; acknowledged: boolean };
const Context = createContext<Controls | null>(null);
export function useCommunityPinScope() {
  return useContext(Context);
}

export function CommunityPinScope({
  scope,
  pinIds,
  children,
}: {
  scope?: ModerationScope;
  pinIds: string[] | null;
  children: ReactNode;
}) {
  const t = useT(),
    actor = useReactionViewer(),
    router = useRouter();
  const first = useRef(JSON.stringify(scope ?? null)),
    retired = useRef(false),
    locked = useRef(false),
    current = useRef(pinIds),
    issued = useRef<PinExpectation | null>(null);
  current.current = pinIds;
  const [pending, setPending] = useState(false),
    [result, setResult] = useState<Result | null>(null);
  if ((scope && actor !== scope.viewerId) || first.current !== JSON.stringify(scope ?? null))
    retired.current = true;
  const begin = (postId: string, pinned: boolean) => {
    if (!scope || retired.current || locked.current || current.current?.includes(postId) !== pinned)
      return false;
    locked.current = true;
    setPending(true);
    setResult(null);
    issued.current = null;
    return true;
  };
  const release = () => {
    if (!retired.current) {
      locked.current = false;
      setPending(false);
    }
  };
  const settle = (expectation: PinExpectation | null) => {
    if (retired.current) return;
    setPending(false);
    setResult(
      expectation ? { kind: 'confirmed', expectation, acknowledged: false } : { kind: 'unknown' },
    );
  };
  const controls = useRef({ begin, release, settle });
  useEffect(() => {
    if (result?.kind !== 'confirmed' || result.acknowledged || retired.current) return;
    if (pinExpectationMet(result.expectation, pinIds)) {
      locked.current = false;
      setResult({ ...result, acknowledged: true });
      return;
    }
    if (issued.current === result.expectation) return;
    issued.current = result.expectation;
    // Independent authorized read after the receipt has been committed locally. A delayed Flight
    // cannot release old controls; only the exact visible list (or selected removal) acknowledges it.
    try {
      router.refresh();
    } catch {
      /* Confirmed status and fresh review remain available. */
    }
  }, [result, pinIds, router]);
  if (retired.current)
    return (
      <p role="alert" className="nx-card p-16">
        {t('common.genericError')}
      </p>
    );
  if (!scope) return <>{children}</>;
  const frozen =
    pending || result?.kind === 'unknown' || (result?.kind === 'confirmed' && !result.acknowledged);
  return (
    <Context.Provider value={controls.current}>
      {result ? (
        <div
          role={result.kind === 'unknown' ? 'alert' : 'status'}
          className="nx-card p-12 space-y-4"
        >
          <p>
            {t(
              result.kind === 'unknown'
                ? 'communities.page.pinUnconfirmed'
                : 'communities.page.pinConfirmed',
            )}
          </p>
          <a
            href={`/c/${scope.slug}#posts-heading`}
            target="_blank"
            rel="noopener noreferrer"
            className="nx-btn-secondary"
          >
            {t('communities.page.pinReview')}
          </a>
        </div>
      ) : null}
      <fieldset
        disabled={frozen}
        aria-busy={pending}
        className="min-w-0 w-full border-0 p-0 space-y-16"
      >
        {children}
      </fieldset>
    </Context.Provider>
  );
}
