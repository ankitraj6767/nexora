'use client';

import { useEffect, useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import { pinCommunityPost, unpinCommunityPost } from './pin-actions';
import type { PinScope } from '@/lib/community-pin-receipt';
import { useCommunityPinScope } from './CommunityPinScope';

export function PinButton({ scope }: { scope: PinScope }) {
  const t = useT(),
    actor = useReactionViewer(),
    context = useCommunityPinScope();
  const { pinned, postId } = scope;
  const [error, setError] = useState<string | null>(null),
    [pending, setPending] = useState(false);
  const first = useRef(JSON.stringify(scope)),
    retired = useRef(false),
    lock = useRef(false),
    mounted = useRef(false);
  if (actor !== scope.viewerId || first.current !== JSON.stringify(scope)) retired.current = true;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  if (retired.current || !context) return null;
  function run() {
    if (!context || retired.current || lock.current || !context.begin(postId, pinned)) return;
    lock.current = true;
    setPending(true);
    setError(null);
    void (async () => {
      try {
        const result = pinned ? await unpinCommunityPost(scope) : await pinCommunityPost(scope);
        if (!mounted.current || retired.current) return;
        if (result.ok) {
          if (pinned) context.settle({ kind: 'unpin', postId });
          else if (result.pinIds?.includes(postId))
            context.settle({ kind: 'pin', postId, ids: result.pinIds });
          else context.settle(null);
        } else if (result.unconfirmed) context.settle(null);
        else {
          lock.current = false;
          context.release();
          setError(
            result.code === 'TOO_MANY_PINS'
              ? t('communities.page.tooManyPins')
              : (result.error ?? t('communities.page.pinFailed')),
          );
        }
      } catch {
        if (mounted.current && !retired.current) context.settle(null);
      } finally {
        if (mounted.current && !retired.current) setPending(false);
      }
    })();
  }
  return (
    <div className="flex flex-col items-end gap-2">
      <button
        type="button"
        onClick={run}
        disabled={pending}
        aria-label={pinned ? t('communities.page.unpinLabel') : t('communities.page.pinLabel')}
        className="nx-btn-ghost px-8 text-2xs"
      >
        <span aria-live="polite">
          {pending
            ? pinned
              ? t('communities.page.unpinning')
              : t('communities.page.pinning')
            : pinned
              ? t('communities.page.unpin')
              : t('communities.page.pin')}
        </span>
      </button>
      {error ? (
        <p role="alert" className="max-w-prose text-end text-2xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
