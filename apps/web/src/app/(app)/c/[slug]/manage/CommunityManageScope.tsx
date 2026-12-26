'use client';
import { createContext, useContext, useRef, useState, type ReactNode } from 'react';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
type ManageContext = {
  begin: () => boolean;
  release: () => void;
  retire: (confirmed: boolean) => void;
};
const Context = createContext<ManageContext | null>(null);
export function useCommunityManageScope() {
  return useContext(Context);
}

/** A closed community (including a commit of uncertain delivery) must not leave its old owner
 * settings, rules or action controls visible. Only a current authorized read can reopen them. */
export function CommunityManageScope({
  communityId,
  slug,
  viewerId,
  children,
}: {
  communityId: string;
  slug: string;
  viewerId: string;
  children: ReactNode;
}) {
  const t = useT(),
    activeViewer = useReactionViewer();
  const [pending, setPending] = useState(false);
  const [retirement, setRetirement] = useState<'confirmed' | 'unknown' | null>(null);
  const lock = useRef(false),
    retired = useRef(false);
  const initial = useRef(JSON.stringify([communityId, slug, viewerId]));
  if (
    activeViewer !== viewerId ||
    initial.current !== JSON.stringify([communityId, slug, viewerId])
  )
    retired.current = true;
  const begin = () => {
    if (lock.current || retired.current) return false;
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
    setRetirement(confirmed ? 'confirmed' : 'unknown');
  };
  if (retired.current)
    return (
      <section
        className="nx-card p-16 space-y-8"
        role={retirement === 'confirmed' ? 'status' : 'alert'}
      >
        <p>
          {t(
            retirement === 'confirmed'
              ? 'communityManage.danger.closedConfirmed'
              : retirement === 'unknown'
                ? 'communityManage.danger.closeUnconfirmed'
                : 'common.genericError',
          )}
        </p>
        <a href="/communities#mine-heading" className="nx-btn-secondary">
          {t('communityManage.danger.reviewCommunities')}
        </a>
      </section>
    );
  return (
    <Context.Provider value={{ begin, release, retire }}>
      <fieldset disabled={pending} aria-busy={pending} className="min-w-0 w-full border-0 p-0">
        {children}
      </fieldset>
    </Context.Provider>
  );
}
