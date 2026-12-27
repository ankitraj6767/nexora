'use client';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import { isPageFollowId, type PageFollowReceipt } from '@/lib/page-follow-receipt';
import { followPage, unfollowPage } from '../pages-actions';
type Scope = {
  pageId: string;
  viewerId?: string;
  state: PageFollowReceipt;
  canAct: boolean;
  pending: boolean;
  unconfirmed: boolean;
  scopeChanged: boolean;
  error: string | null;
  toggle: () => void;
};
const PageFollowContext = createContext<Scope | null>(null);
/** The same current native receipt updates the count and desired-state control; no optimistic delta. */
export function PageFollowScope({
  pageId,
  viewerId,
  following,
  followerCount,
  children,
}: {
  pageId: string;
  viewerId?: string;
  following: boolean;
  followerCount: number;
  children: ReactNode;
}) {
  const t = useT(),
    active = useReactionViewer();
  const [snapshot, setSnapshot] = useState<{ source: string; receipt: PageFollowReceipt } | null>(
    null,
  );
  const source = JSON.stringify([pageId, viewerId, following, followerCount]);
  const initial = useRef({ pageId, viewerId }),
    retired = useRef(false),
    mounted = useRef(false);
  if (
    initial.current.pageId !== pageId ||
    initial.current.viewerId !== viewerId ||
    active !== viewerId
  )
    retired.current = true;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  if (snapshot && snapshot.source !== source) setSnapshot(null);
  const current =
    snapshot?.source === source ? snapshot.receipt : { pageId, following, followerCount };
  const [pending, setPending] = useState(false),
    [unconfirmed, setUnconfirmed] = useState(false),
    [scopeChanged, setScopeChanged] = useState(false),
    [error, setError] = useState<string | null>(null);
  const lock = useRef(false),
    currentSource = useRef(source);
  currentSource.current = source;
  const canAct =
    isPageFollowId(viewerId) &&
    isPageFollowId(pageId) &&
    !retired.current &&
    typeof following === 'boolean' &&
    Number.isSafeInteger(followerCount) &&
    followerCount >= 0;
  function toggle() {
    if (!viewerId || !canAct || pending || unconfirmed || scopeChanged || lock.current) return;
    const desired = !current.following;
    lock.current = true;
    setPending(true);
    setError(null);
    void (async () => {
      try {
        const result = desired
          ? await followPage(pageId, viewerId)
          : await unfollowPage(pageId, viewerId);
        if (!mounted.current || retired.current) return;
        const receipt = result.receipt;
        if (
          result.ok &&
          receipt?.pageId === pageId &&
          receipt.following === desired &&
          Number.isSafeInteger(receipt.followerCount) &&
          receipt.followerCount >= 0
        ) {
          setSnapshot({ source: currentSource.current, receipt });
          lock.current = false;
        } else if (result.code === 'PAGE_FOLLOW_SCOPE_CHANGED') setScopeChanged(true);
        else if (result.ok || result.code === 'PAGE_FOLLOW_UNCONFIRMED') setUnconfirmed(true);
        else {
          setError(result.error ?? t('pages.actionError'));
          lock.current = false;
        }
      } catch {
        if (mounted.current && !retired.current) setUnconfirmed(true);
      } finally {
        if (mounted.current && !retired.current) setPending(false);
      }
    })();
  }
  return (
    <PageFollowContext.Provider
      value={{
        pageId,
        viewerId,
        state: current,
        canAct,
        pending,
        unconfirmed,
        scopeChanged,
        error,
        toggle,
      }}
    >
      {children}
    </PageFollowContext.Provider>
  );
}
export function PageFollowerCount() {
  const t = useT(),
    scope = useContext(PageFollowContext);
  if (
    !scope ||
    scope.scopeChanged ||
    scope.unconfirmed ||
    !Number.isSafeInteger(scope.state.followerCount) ||
    scope.state.followerCount < 0
  )
    return null;
  return <span> · {t('common.followers', { count: scope.state.followerCount })}</span>;
}
export function FollowPageButton() {
  const t = useT(),
    scope = useContext(PageFollowContext);
  if (!scope?.canAct) return null;
  if (scope.unconfirmed || scope.scopeChanged)
    return (
      <div className="flex flex-col items-end gap-4" role="alert">
        <p className="text-xs text-danger">{t('pages.followUnconfirmed')}</p>
        <a
          href={`/pages/${scope.pageId}`}
          target="_blank"
          rel="noreferrer"
          className="nx-focusable text-xs underline"
        >
          {t('pages.reviewPage')}
        </a>
      </div>
    );
  return (
    <div className="flex flex-col items-end gap-4">
      <button
        type="button"
        onClick={scope.toggle}
        disabled={scope.pending}
        aria-pressed={scope.state.following}
        className={scope.state.following ? 'nx-btn-secondary' : 'nx-btn-primary'}
      >
        {scope.pending
          ? t('common.loading')
          : scope.state.following
            ? t('pages.following')
            : t('pages.follow')}
      </button>
      {scope.error ? (
        <span role="alert" className="text-xs text-danger">
          {scope.error}
        </span>
      ) : null}
    </div>
  );
}
