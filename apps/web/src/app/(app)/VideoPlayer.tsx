'use client';

import { useEffect, useRef, useState } from 'react';
import type { MediaView } from '@/lib/types';

/**
 * Plays a video's adaptive HLS stream.
 *
 * Safari (and every iOS browser) plays HLS natively; elsewhere hls.js feeds the same stream through Media Source
 * Extensions. hls.js is loaded only when a video is actually played, so a feed with no videos pays nothing for it.
 *
 * The player attaches on the first play, not on render: a feed of ten videos must not fetch ten playlists nobody
 * pressed play on. The playlist links the server hands out last an hour, and every segment is re-signed as it is
 * fetched, so a video started late or watched to the end keeps working.
 */
export function VideoPlayer({
  media,
  className = '',
  autoPlay = false,
  loop = false,
  muted = false,
  onPlay,
  onProgress,
}: {
  media: MediaView;
  className?: string;
  /** Muted autoplay for the reels surface; ordinary posts wait for a tap. */
  autoPlay?: boolean;
  loop?: boolean;
  muted?: boolean;
  onPlay?: () => void;
  /** Fraction watched, reported as it changes. */
  onProgress?: (fraction: number) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const attached = useRef(false);
  const destroy = useRef<(() => void) | null>(null);
  const [error, setError] = useState<string | null>(null);

  const renditions = media.renditions ?? [];
  const master = renditions.find((rendition) => rendition.variant === 'HLS')?.url;
  const poster = renditions.find((rendition) => rendition.variant === 'POSTER')?.url;
  const ratio = media.width && media.height ? media.width / media.height : 16 / 9;

  useEffect(() => () => destroy.current?.(), []);

  const attach = async (): Promise<boolean> => {
    const video = videoRef.current;
    if (!video || !master) {
      return false;
    }
    if (attached.current) {
      return true;
    }
    attached.current = true;
    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = master;
      return true;
    }
    const { default: Hls } = await import('hls.js');
    if (!Hls.isSupported()) {
      setError('This browser can’t play this video.');
      return false;
    }
    const hls = new Hls({ enableWorker: true, lowLatencyMode: false, capLevelToPlayerSize: true });
    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (data.fatal) {
        setError(
          data.type === Hls.ErrorTypes.NETWORK_ERROR
            ? 'The video stopped loading. Reload the page to continue.'
            : 'This video couldn’t be played.',
        );
        hls.destroy();
      }
    });
    hls.loadSource(master);
    hls.attachMedia(video);
    destroy.current = () => hls.destroy();
    return true;
  };

  useEffect(() => {
    if (!autoPlay) {
      return;
    }
    const video = videoRef.current;
    if (!video) {
      return;
    }
    // Reels: play while mostly on screen, pause when scrolled away.
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            void attach().then((ok) => (ok ? video.play().catch(() => undefined) : undefined));
          } else {
            video.pause();
          }
        }
      },
      { threshold: 0.7 },
    );
    observer.observe(video);
    return () => observer.disconnect();
    // attach is stable for the life of this element.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoPlay, master]);

  if (media.status !== 'READY' || !master) {
    const failed = media.status === 'FAILED' || media.status === 'REJECTED';
    return (
      <div
        className={`flex items-center justify-center rounded-md bg-surface-sunken ${className}`}
        style={{ aspectRatio: String(Math.min(Math.max(ratio, 9 / 16), 16 / 9)) }}
        role="img"
        aria-label={failed ? 'Video unavailable' : 'Video still processing'}
      >
        <span className="rounded-sm bg-surface/90 px-8 py-2 text-xs text-text-muted">
          {failed ? 'This video couldn’t be shown' : 'Processing video…'}
        </span>
      </div>
    );
  }

  return (
    <div className={`relative overflow-hidden rounded-md bg-black ${className}`}>
      {/* User uploads carry no caption track yet (tracked in TODO.md); the alt text labels the player. */}
      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
      <video
        ref={videoRef}
        className="h-full w-full"
        style={{ aspectRatio: String(Math.min(Math.max(ratio, 9 / 16), 16 / 9)) }}
        poster={poster}
        controls
        playsInline
        preload="none"
        loop={loop}
        muted={muted}
        aria-label={media.altText ?? 'Video'}
        onPlay={(event) => {
          if (!attached.current) {
            // The first press: attach the stream, then play it.
            const video = event.currentTarget;
            video.pause();
            void attach().then((ok) => (ok ? video.play().catch(() => undefined) : undefined));
            return;
          }
          onPlay?.();
        }}
        onTimeUpdate={(event) => {
          const video = event.currentTarget;
          if (onProgress && video.duration > 0) {
            onProgress(video.currentTime / video.duration);
          }
        }}
      />
      {error ? (
        <p
          role="alert"
          className="absolute inset-x-8 bottom-48 rounded-sm bg-surface/95 px-8 py-4 text-xs text-text"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}
