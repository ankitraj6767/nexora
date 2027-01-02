'use client';

import type { CommentGifConfig } from '@/lib/types';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ReelComments } from './ReelComments';
import { ReelReaction } from './ReelReaction';
import { SaveButton } from '@/app/(public)/p/[postId]/SaveButton';
import type { ReasonOption, ShortVideoView } from '@/lib/types';
import { compactCount, relativeTime } from '@/lib/format';
import { Avatar } from '../Avatar';
import { ReportDialog } from '../ReportDialog';
import { recordWatch, type WatchEvent } from '../shortvideo-actions';
import { VideoPlayer } from '../VideoPlayer';
import { useT } from '@/i18n/client';
import { normaliseTag, tagPath } from '@/lib/hashtags';

/**
 * One short video in the reels surface.
 *
 * <h2>Playback</h2>
 * Muted, looping, and playing only while mostly on screen (the reels convention); sound is one tap on the
 * controls. The stream is the server's HLS ladder, attached when the card first becomes visible. Comments and
 * reactions live on the companion post: the Comments button opens them in a panel over the player
 * (`ReelComments`), and "Open" leads to the post itself.
 *
 * <h2>The telemetry is real</h2>
 * An `IMPRESSION` is recorded once, the first time the card actually enters the viewport, via an
 * IntersectionObserver — which is what the event means. It is not fired on mount, because a card
 * mounted below the fold has not been seen.
 */
const MARKS: [number, WatchEvent][] = [
  [0.25, 'P25'],
  [0.5, 'P50'],
  [0.75, 'P75'],
  [0.98, 'COMPLETE'],
];

export function ReelCard({
  video,
  viewerId,
  editWindowSeconds,
  gifConfig,
  reportOptions,
}: {
  video: ShortVideoView;
  viewerId?: string;
  editWindowSeconds?: number;
  gifConfig?: CommentGifConfig | null;
  reportOptions: ReasonOption[];
}) {
  const t = useT();
  const ref = useRef<HTMLElement>(null);
  const seen = useRef(false);
  const [commentsOpen, setCommentsOpen] = useState(false);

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
  // Each milestone is reported once per page view; the server aggregates them into completion rates.
  const sent = useRef(new Set<WatchEvent>());
  const report = (event: WatchEvent) => {
    if (!sent.current.has(event)) {
      sent.current.add(event);
      void recordWatch(video.id, event);
    }
  };

  return (
    <article ref={ref} className="nx-card overflow-hidden">
      <VideoPlayer
        media={video.media}
        className="max-h-[70vh]"
        autoPlay
        muted
        loop
        analyticsItemId={video.id}
        onPlay={() => report('START')}
        onProgress={(fraction) => {
          for (const [mark, event] of MARKS) {
            if (fraction >= mark) {
              report(event);
            }
          }
        }}
      />
      <span className="sr-only">{t('reels.seconds', { count: seconds })}</span>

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
            {video.hashtags.map((tag, index) =>
              normaliseTag(tag) === tag ? (
                <Link
                  key={`${tag}:${index}`}
                  href={tagPath(tag)}
                  className="nx-focusable rounded-sm hover:underline"
                >
                  #{tag}
                </Link>
              ) : (
                <span key={`${tag}:${index}`}>#{tag}</span>
              ),
            )}
          </p>
        ) : null}

        <div className="mt-12 flex flex-wrap items-center gap-12 border-t border-border pt-8 text-xs text-text-muted">
          <span>
            <span className="font-semibold text-text">{compactCount(video.viewCount)}</span>{' '}
            {t('reels.views')}
          </span>
          <ReelReaction
            key={`${viewerId ?? ''}:${video.postId}`}
            postId={video.postId}
            viewerId={viewerId}
            count={video.reactionCount}
            own={video.viewerReaction}
          />
          <button
            type="button"
            onClick={() => setCommentsOpen(true)}
            className="nx-btn-ghost px-12"
            aria-haspopup="dialog"
          >
            {t('reels.commentsButton', { n: compactCount(video.commentCount) })}
          </button>
          {viewerId ? (
            <SaveButton
              key={`${viewerId}:${video.postId}`}
              postId={video.postId}
              viewerId={viewerId}
              initialSaved={video.viewerBookmarked}
            />
          ) : null}
          {viewerId && viewerId === video.authorId ? (
            <Link href={`/reels/${video.id}/edit`} className="nx-btn-ghost ms-auto px-12">
              {t('reels.edit')}
            </Link>
          ) : null}
          {viewerId && video.authorId && viewerId !== video.authorId ? (
            <ReportDialog
              key={`${viewerId}:${video.id}`}
              targetType="SHORT_VIDEO"
              targetId={video.id}
              expectedViewerId={viewerId}
              targetLabel={t('reportHistory.reelTarget')}
              sourceSurface="REELS"
              reasons={reportOptions}
              compact
            />
          ) : null}
          <Link
            href={`/p/${video.postId}`}
            className={`nx-btn-ghost px-12 ${viewerId && viewerId === video.authorId ? '' : 'ms-auto'}`}
          >
            {t('reels.open')}
          </Link>
        </div>
      </div>
      <ReelComments
        key={`${viewerId ?? ''}:${video.postId}`}
        postId={video.postId}
        viewerId={viewerId}
        editWindowSeconds={editWindowSeconds}
        gifConfig={gifConfig}
        open={commentsOpen}
        onClose={() => setCommentsOpen(false)}
      />
    </article>
  );
}
