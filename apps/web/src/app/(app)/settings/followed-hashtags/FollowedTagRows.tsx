'use client';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useReactionViewer } from '@/app/_post/reactions';
import { useLocale, useT } from '@/i18n/client';
import { absoluteTime } from '@/lib/format';
import { tagPath } from '@/lib/hashtags';
import type { FollowedTagSelection } from '@/lib/followed-hashtags';
import { FOLLOWED_TAGS_HREF } from '@/lib/followed-tag-navigation';
import { openFollowedTag, unfollowOwnTag } from './followed-tag-actions';

export function FollowedTagScope({
  viewerId,
  children,
}: {
  viewerId: string;
  children: ReactNode;
}) {
  const active = useReactionViewer(),
    t = useT(),
    retired = useRef(false),
    initial = useRef(viewerId);
  if (active !== viewerId || initial.current !== viewerId) retired.current = true;
  if (!retired.current) return children;
  return (
    <section role="alert" className="nx-card p-24 space-y-8 text-center">
      <p>{t('tags.followed.unavailable')}</p>
      <a href={FOLLOWED_TAGS_HREF} className="nx-btn-secondary">
        {t('tags.followed.newest')}
      </a>
    </section>
  );
}
type Stage = 'idle' | 'opening' | 'unfollowing' | 'removed' | 'review';
export function FollowedTagRow({ selection }: { selection: FollowedTagSelection }) {
  const { t, formatLocale } = useLocale(),
    active = useReactionViewer();
  const original = useRef(selection),
    retired = useRef(false),
    activeRef = useRef(active);
  activeRef.current = active;
  if (
    active !== selection.viewerId ||
    original.current.viewerId !== selection.viewerId ||
    original.current.tag !== selection.tag ||
    original.current.followedAt !== selection.followedAt ||
    original.current.cursor !== selection.cursor
  )
    retired.current = true;
  const [mounted, setMounted] = useState(false),
    [stage, setStage] = useState<Stage>('idle'),
    [openError, setOpenError] = useState(false);
  const alive = useRef(false),
    generation = useRef(0),
    lock = useRef(false);
  useLayoutEffect(() => {
    alive.current = true;
    setMounted(true);
    return () => {
      alive.current = false;
      generation.current += 1;
    };
  }, []);
  const current = () =>
    alive.current && !retired.current && activeRef.current === selection.viewerId;
  const enabled = mounted && !retired.current && stage === 'idle';
  async function open() {
    if (!current() || !enabled || lock.current) return;
    lock.current = true;
    setOpenError(false);
    setStage('opening');
    const epoch = generation.current;
    let navigating = false;
    try {
      const result = await openFollowedTag(original.current);
      if (!current() || generation.current !== epoch) return;
      if (result.kind === 'open' && result.tag === selection.tag) {
        window.location.assign(tagPath(result.tag));
        navigating = true;
      } else setOpenError(true);
    } catch {
      if (current() && generation.current === epoch) setOpenError(true);
    } finally {
      if (current() && generation.current === epoch && !navigating) {
        lock.current = false;
        setStage('idle');
      }
    }
  }
  async function unfollow() {
    if (!current() || !enabled || lock.current) return;
    lock.current = true;
    setOpenError(false);
    setStage('unfollowing');
    const epoch = generation.current;
    try {
      const result = await unfollowOwnTag(original.current);
      if (!current() || generation.current !== epoch) return;
      setStage(result.kind === 'confirmed' && result.tag === selection.tag ? 'removed' : 'review');
    } catch {
      if (current() && generation.current === epoch) setStage('review');
    }
  }
  if (retired.current) return <p role="alert">{t('tags.followed.unavailable')}</p>;
  if (stage === 'removed')
    return (
      <section role="status" className="nx-card space-y-8 p-16 text-sm">
        <p>{t('tags.followed.removed', { tag: selection.tag })}</p>
        <a href={FOLLOWED_TAGS_HREF} className="nx-btn-secondary">
          {t('tags.followed.newest')}
        </a>
      </section>
    );
  return (
    <div className="nx-card space-y-8 p-16">
      <div>
        <p className="break-words font-semibold text-text">#{selection.tag}</p>
        <p className="text-xs text-text-muted">
          {t('tags.followed.followedAt', {
            time: absoluteTime(selection.followedAt, formatLocale),
          })}
        </p>
      </div>
      {stage === 'review' ? (
        <div role="alert" className="space-y-8">
          <p className="text-sm text-danger">{t('tags.followed.unconfirmed')}</p>
          <a href={FOLLOWED_TAGS_HREF} className="nx-btn-secondary">
            {t('tags.followed.newest')}
          </a>
        </div>
      ) : (
        <>
          {openError ? (
            <p role="alert" className="text-sm text-text-muted">
              {t('tags.followed.openUnavailable')}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-8">
            <button
              type="button"
              className="nx-btn-secondary"
              disabled={!enabled}
              onClick={() => void open()}
            >
              {stage === 'opening'
                ? t('common.loading')
                : t('tags.followed.open', { tag: selection.tag })}
            </button>
            <button
              type="button"
              className="nx-btn-ghost"
              disabled={!enabled}
              onClick={() => void unfollow()}
            >
              {stage === 'unfollowing'
                ? t('tags.followed.unfollowing')
                : t('tags.followed.unfollow', { tag: selection.tag })}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
