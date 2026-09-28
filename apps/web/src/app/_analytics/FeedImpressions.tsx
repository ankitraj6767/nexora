'use client';

import { useEffect, useRef } from 'react';
import { useAnalytics } from './AnalyticsProvider';

/** At least half the card on screen… */
const VISIBLE_RATIO = 0.5;
/** …for at least a second, or it was scrolled past rather than seen (`EVENT_SCHEMA.md` §3.3). */
const MIN_DWELL_MS = 1_000;
/** `feed_impression` is batched: one event per this many qualifying cards, and the remainder on leave. */
const BATCH = 10;

interface Seen {
  postId: string;
  position: number;
  dwellMs: number;
}

/**
 * Feed impressions: wraps a server-rendered feed list and measures which cards were actually seen.
 *
 * Each item marks itself with `data-impression-id`, `data-impression-position` and `data-impression-media`; one
 * `IntersectionObserver` watches them all. A card counts once it has been at least half visible for a second, and
 * is recorded when it stops being visible (scrolled away, tab hidden, page left) with the time it was on screen.
 * Each card counts once per page view. Qualifying cards go out as a `post_impression` each and, batched, as
 * `feed_impression` — the per-post rows are the hide-rate denominator, the batch is the composition measure.
 *
 * Time only accrues while the tab is visible: a feed left open behind another tab has not been read.
 */
export function FeedImpressions({
  feedKind,
  rankerVersion,
  children,
}: {
  feedKind: string;
  rankerVersion: number;
  children: React.ReactNode;
}) {
  const { track } = useAnalytics();
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = container.current;
    if (!root || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const items = Array.from(root.querySelectorAll<HTMLElement>('[data-impression-id]'));
    const visibleSince = new Map<HTMLElement, number>();
    const intersecting = new Set<HTMLElement>();
    const reported = new Set<string>();
    let batch: Seen[] = [];

    const emitBatch = () => {
      if (batch.length === 0) {
        return;
      }
      track('feed_impression', {
        feedKind,
        rankerVersion,
        postIds: batch.map((seen) => seen.postId),
        positions: batch.map((seen) => seen.position),
        dwellMs: batch.map((seen) => seen.dwellMs),
      });
      batch = [];
    };

    const finish = (element: HTMLElement, now: number) => {
      const since = visibleSince.get(element);
      visibleSince.delete(element);
      const postId = element.dataset.impressionId;
      if (since === undefined || !postId || reported.has(postId)) {
        return;
      }
      const dwellMs = Math.round(now - since);
      if (dwellMs < MIN_DWELL_MS) {
        return;
      }
      reported.add(postId);
      const position = Number(element.dataset.impressionPosition ?? '0');
      track('post_impression', {
        postId,
        position,
        feedKind,
        dwellMs,
        mediaVisible: element.dataset.impressionMedia === '1',
      });
      batch.push({ postId, position, dwellMs });
      if (batch.length >= BATCH) {
        emitBatch();
      }
    };

    const observer = new IntersectionObserver(
      (entries) => {
        const now = performance.now();
        for (const entry of entries) {
          const element = entry.target as HTMLElement;
          if (entry.isIntersecting && entry.intersectionRatio >= VISIBLE_RATIO) {
            intersecting.add(element);
            if (document.visibilityState === 'visible' && !visibleSince.has(element)) {
              visibleSince.set(element, now);
            }
          } else {
            intersecting.delete(element);
            finish(element, now);
          }
        }
      },
      { threshold: [0, VISIBLE_RATIO] },
    );
    items.forEach((item) => observer.observe(item));

    const onVisibility = () => {
      const now = performance.now();
      if (document.visibilityState === 'hidden') {
        for (const element of [...visibleSince.keys()]) {
          finish(element, now);
        }
        emitBatch();
      } else {
        for (const element of intersecting) {
          visibleSince.set(element, now);
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      const now = performance.now();
      for (const element of [...visibleSince.keys()]) {
        finish(element, now);
      }
      emitBatch();
    };
  }, [track, feedKind, rankerVersion]);

  return <div ref={container}>{children}</div>;
}
