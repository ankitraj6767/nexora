'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import type { ShortVideoView } from '@/lib/types';
import { compactCount, relativeTime } from '@/lib/format';
import { Avatar } from '../Avatar';
import { recordWatch } from '../shortvideo-actions';

/**
 * One short video in the reels surface.
 *
 * <h2>Why this is a card and not an autoplaying player</h2>
 * There is no avatar or media rendition endpoint wired into the web client yet, so a `<video>` here
 * would point at nothing. Rather than fake a player, this shows the video's real metadata — author,
 * caption, duration, and its true counts — and links to the post for comments and reactions, which
 * already exist on the post routes (`postId` is exactly why the short video carries one).
 *
 * <h2>The telemetry is real</h2>
 * An `IMPRESSION` is recorded once, the first time the card actually enters the viewport, via an
 * IntersectionObserver — which is what the event means. It is not fired on mount, because a card
 * mounted below the fold has not been seen.
 */
export function ReelCard({ video }: { video: ShortVideoView }) {
  const ref = useRef<HTMLElement>(null);
  const seen = useRef(false);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && !seen.current) {
            seen.current = true;
            void recordWatch(video.id, 'IMPRESSION');
            observer.disconnect();
          }
        }
      },
      { threshold: 0.6 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [video.id]);

  const seconds = Math.round(video.durationMs / 1000);

  return (
    <article ref={ref} className="nx-card overflow-hidden">
      {/* Cover stand-in. A 9:16 tinted panel with a duration chip, until media renditions land. */}
      <div className="relative flex aspect-[9/16] max-h-96 items-center justify-center bg-accent-subtle">
        <span aria-hidden="true" className="text-4xl text-accent-text">
          ▶
        </span>
        <span className="absolute bottom-8 right-8 rounded-sm bg-overlay px-6 py-2 text-2xs font-medium text-text-on-accent">
          {seconds}s
        </span>
      </div>

      <div className="p-16">
        <div className="flex items-center gap-8">
          <Avatar displayName={video.authorDisplayName} size="sm" />
          <div className="min-w-0">
            <Link
              href={`/u/${video.authorHandle}`}
              className="nx-focusable block truncate rounded-sm text-sm font-semibold text-text hover:underline"
            >
              {video.authorDisplayName}
            </Link>
            <p className="text-xs text-text-muted">
              @{video.authorHandle} · {relativeTime(video.createdAt)}
            </p>
          </div>
        </div>

        {video.caption ? (
          <p className="mt-12 whitespace-pre-wrap text-sm text-text">{video.caption}</p>
        ) : null}

        {video.hashtags.length > 0 ? (
          <p className="mt-8 flex flex-wrap gap-6 text-xs text-accent-text">
            {video.hashtags.map((tag) => (
              <span key={tag}>#{tag}</span>
            ))}
          </p>
        ) : null}

        <div className="mt-12 flex items-center gap-16 border-t border-border pt-8 text-xs text-text-muted">
          <span>
            <span className="font-semibold text-text">{compactCount(video.viewCount)}</span> views
          </span>
          <span>
            <span className="font-semibold text-text">{compactCount(video.reactionCount)}</span>{' '}
            reactions
          </span>
          <Link href={`/p/${video.postId}`} className="nx-btn-ghost ml-auto px-12">
            Open
          </Link>
        </div>
      </div>
    </article>
  );
}
