'use client';

import { useEffect, useRef } from 'react';
import {
  sourceFromPath,
  type AnalyticsEventName,
  type AnalyticsEventProperties,
} from '@/lib/analytics/catalogue';
import { useAnalytics } from './AnalyticsProvider';

/**
 * Records one event when a server-rendered page mounts: the page knows the facts (a search's result count, a
 * notification's category) and this carries them to the browser queue. Renders nothing.
 *
 * `onceKey` decides what counts as "the same view": a soft navigation to another search re-renders this with a
 * new key and records again; a re-render of the same page does not.
 */
export function TrackEvent<N extends AnalyticsEventName>({
  name,
  properties,
  onceKey,
}: {
  name: N;
  properties: AnalyticsEventProperties[N];
  onceKey: string;
}) {
  const { track } = useAnalytics();
  useEffect(() => {
    track(name, properties);
    // Keyed on the view, not on the object identity of `properties`, which is new on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track, name, onceKey]);
  return null;
}

/** `post_opened`, with the source taken from where the viewer navigated from. */
export function TrackPostOpened({ postId }: { postId: string }) {
  const { track, previousPath } = useAnalytics();
  useEffect(() => {
    track('post_opened', { postId, source: sourceFromPath(previousPath()) });
  }, [track, previousPath, postId]);
  return null;
}

/** `profile_viewed`, with the source taken from where the viewer navigated from. */
export function TrackProfileViewed({
  targetUserId,
  isOwn,
}: {
  targetUserId: string;
  isOwn: boolean;
}) {
  const { track, previousPath } = useAnalytics();
  useEffect(() => {
    track('profile_viewed', { targetUserId, isOwn, source: sourceFromPath(previousPath()) });
  }, [track, previousPath, targetUserId, isOwn]);
  return null;
}

/**
 * Records a result or notification being opened, for lists a Server Component renders.
 *
 * One delegated `click` listener on the list rather than a handler per link: the rows stay plain server-rendered
 * `<Link>`s, and keyboard activation (Enter on a focused link) dispatches the same `click`. Each row carries its
 * facts as `data-track-*` attributes; the listener reads the row the click landed in.
 */
function useRowClicks(onRow: (row: DOMStringMap) => void) {
  const container = useRef<HTMLDivElement>(null);
  const handler = useRef(onRow);
  handler.current = onRow;
  useEffect(() => {
    const root = container.current;
    if (!root) {
      return;
    }
    const listener = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest('a[href]')) {
        return;
      }
      const row = target.closest<HTMLElement>('[data-track-id]');
      if (row && root.contains(row)) {
        handler.current(row.dataset);
      }
    };
    root.addEventListener('click', listener);
    return () => root.removeEventListener('click', listener);
  }, []);
  return container;
}

/** `search_result_opened`. Rows carry `data-track-id`, `data-track-type` and `data-track-position`. */
export function SearchResultClicks({ children }: { children: React.ReactNode }) {
  const { track } = useAnalytics();
  const container = useRowClicks((row) =>
    track('search_result_opened', {
      resultId: row.trackId ?? '',
      resultType: row.trackType ?? 'UNKNOWN',
      position: Number(row.trackPosition ?? '0'),
    }),
  );
  return <div ref={container}>{children}</div>;
}

/** `notification_opened` from the in-app list. Rows carry `data-track-id` and `data-track-category`. */
export function NotificationClicks({ children }: { children: React.ReactNode }) {
  const { track } = useAnalytics();
  const container = useRowClicks((row) =>
    track('notification_opened', {
      notificationId: row.trackId ?? '',
      category: row.trackCategory ?? 'UNKNOWN',
      channel: 'in_app',
    }),
  );
  return <div ref={container}>{children}</div>;
}
