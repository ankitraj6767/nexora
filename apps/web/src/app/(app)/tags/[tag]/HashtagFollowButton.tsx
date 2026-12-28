'use client';
import { useLayoutEffect, useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import { tagPath } from '@/lib/hashtags';
import { setHashtagFollow } from './hashtag-actions';

/** Current-account exact native desired state; no optimistic press or ambiguous replay. */
export function HashtagFollowButton({
  tag,
  initialFollowing,
  viewerId,
}: {
  tag: string;
  initialFollowing: boolean;
  viewerId: string;
}) {
  const t = useT(),
    active = useReactionViewer(),
    scope = useRef({ tag, viewerId }),
    activeRef = useRef(active),
    retired = useRef(false);
  activeRef.current = active;
  if (active !== viewerId || scope.current.tag !== tag || scope.current.viewerId !== viewerId)
    retired.current = true;
  const [mounted, setMounted] = useState(false),
    [pending, setPending] = useState(false),
    [unknown, setUnknown] = useState(false);
  const [source, setSource] = useState(initialFollowing),
    [following, setFollowing] = useState(initialFollowing);
  const lock = useRef(false),
    generation = useRef(0),
    alive = useRef(false),
    confirmed = useRef(initialFollowing);
  useLayoutEffect(() => {
    alive.current = true;
    setMounted(true);
    return () => {
      alive.current = false;
      generation.current += 1;
    };
  }, []);
  if (initialFollowing !== source) {
    setSource(initialFollowing);
    if (!lock.current && !unknown) {
      confirmed.current = initialFollowing;
      setFollowing(initialFollowing);
    }
  }
  const current = () => !retired.current && activeRef.current === viewerId;
  const known = current() && !unknown && typeof following === 'boolean';
  async function toggle() {
    if (
      !mounted ||
      !alive.current ||
      !current() ||
      !known ||
      lock.current ||
      confirmed.current !== following
    )
      return;
    lock.current = true;
    const desired = !following,
      visit = generation.current;
    const stillCurrent = () => alive.current && current() && generation.current === visit;
    setPending(true);
    try {
      const result = await setHashtagFollow(tag, desired, viewerId);
      if (!stillCurrent()) return;
      if (result?.ok === true && result.tag === tag && result.following === desired) {
        confirmed.current = desired;
        setFollowing(desired);
        lock.current = false;
      } else setUnknown(true);
    } catch {
      if (stillCurrent()) setUnknown(true);
    } finally {
      if (stillCurrent()) setPending(false);
    }
  }
  return (
    <div className="flex flex-col items-end gap-4">
      <button
        type="button"
        onClick={() => void toggle()}
        aria-pressed={known ? following : undefined}
        disabled={!mounted || pending || !known}
        className={known && following ? 'nx-btn-secondary px-16' : 'nx-btn-primary px-16'}
      >
        {known && following ? <span aria-hidden="true">✓</span> : null}
        {t('tags.follow')}
        <span className="sr-only"> #{tag}</span>
      </button>
      {known && following ? (
        <p className="text-xs text-text-muted">{t('tags.youFollow', { tag })}</p>
      ) : null}
      {!known ? (
        <div role="alert" className="space-y-4 text-xs text-danger">
          <p>{t(retired.current ? 'tags.statusUnavailable' : 'tags.followUnconfirmed')}</p>
          <a href={tagPath(tag)} className="nx-btn-secondary px-12 text-xs">
            {t('tags.reviewFollow')}
          </a>
        </div>
      ) : null}
    </div>
  );
}
