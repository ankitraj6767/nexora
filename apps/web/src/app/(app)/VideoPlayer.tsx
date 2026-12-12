'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import type { MediaRendition, MediaView } from '@/lib/types';
import { isMeteredConnection } from '@/lib/network';
import { useAnalytics } from '../_analytics/AnalyticsProvider';
import { useDataSaver } from '../_data-saver/DataSaverProvider';

/** The smallest HLS rung (`HLS_360` when it exists), for data saver on a browser that plays HLS natively. */
function lowestRung(renditions: MediaRendition[]): string | undefined {
  return renditions
    .filter((rendition) => /^HLS_\d+$/.test(rendition.variant))
    .sort((a, b) => a.height - b.height)[0]?.url;
}

const QUARTILES = [
  [0.25, 'video_25_percent'],
  [0.5, 'video_50_percent'],
  [0.75, 'video_75_percent'],
] as const;

/**
 * Plays a video's adaptive HLS stream.
 *
 * Safari (and every iOS browser) plays HLS natively; elsewhere hls.js feeds the same stream through Media Source
 * Extensions. hls.js is loaded only when a video is actually played, so a feed with no videos pays nothing for it.
 *
 * The player attaches on the first play, not on render: a feed of ten videos must not fetch ten playlists nobody
 * pressed play on. The playlist links the server hands out last an hour, and every segment is re-signed as it is
 * fetched, so a video started late or watched to the end keeps working.
 *
 * <h2>Captions come from exactly one source</h2>
 * The author's tracks arrive twice: as `media.captions` (signed `.vtt` links) and as the master playlist's
 * `SUBTITLES` group. Both would otherwise end up in the caption menu, so:
 * - hls.js active → no `<track>` elements at all; hls.js turns the `SUBTITLES` group into text tracks itself.
 * - native HLS (Safari, iOS) → `<track kind="subtitles">` per caption. If the browser also surfaces the
 *   playlist's group once metadata loads, the `<track>` elements are dropped so the menu lists each language once.
 *
 * <h2>Data saver</h2>
 * With data saver on (`useDataSaver`), nothing plays by itself: `autoPlay` is ignored, the poster is all that
 * loads, and a tap starts the stream at the lowest rung — hls.js starts at level 0 and is capped there, and a
 * native-HLS browser is given the `HLS_360` rung's own playlist instead of the adaptive master.
 *
 * <h2>Analytics</h2>
 * `video_started` (with whether it autoplayed and how long the first frame took), the 25/50/75 % marks,
 * `video_completed` and `video_replayed`, keyed by `analyticsItemId` — the reel's or story's id where there is one,
 * the media id for a post video. Through the consent-gated queue, like everything else.
 */
export function VideoPlayer({
  media,
  className = '',
  autoPlay = false,
  loop = false,
  muted = false,
  onPlay,
  onProgress,
  analyticsItemId,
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
  /** The id the video events are keyed by. Defaults to the media id. */
  analyticsItemId?: string;
}) {
  const saving = useDataSaver();
  const t = useT();
  const { track } = useAnalytics();
  const itemId = analyticsItemId ?? media.id;
  // Playback bookkeeping for the video events. Refs, because none of it is rendered.
  const watch = useRef({
    requestedAt: 0,
    autoplayed: false,
    started: false,
    marks: new Set<number>(),
    completedThisLoop: false,
    completions: 0,
    replays: 0,
    lastTime: 0,
    watchedMs: 0,
  });
  const videoRef = useRef<HTMLVideoElement>(null);
  const attached = useRef<HTMLVideoElement | null>(null);
  const destroy = useRef<(() => void) | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Null until mounted (the server cannot know); true where the browser plays HLS itself.
  const [nativeHls, setNativeHls] = useState<boolean | null>(null);
  // Set when native HLS already exposes the playlist's SUBTITLES group, so our <track>s would duplicate it.
  const [manifestSubtitles, setManifestSubtitles] = useState(false);

  const renditions = media.renditions ?? [];
  const master = renditions.find((rendition) => rendition.variant === 'HLS')?.url;
  // A late module result must not outlive this particular attachment, even on a reused element.
  const source = useMemo(() => ({ id: media.id, master }), [media.id, master]);
  const activeSource = useRef<typeof source | null>(null);
  const failedSource = useRef<typeof source | null>(null);
  const retryLock = useRef<typeof source | null>(null);
  const [startupFailure, setStartupFailure] = useState<typeof source | null>(null);
  const [retrying, setRetrying] = useState<typeof source | null>(null);
  const attaching = useRef<{
    video: HTMLVideoElement;
    source: typeof source;
    ready: Promise<boolean>;
  } | null>(null);

  useLayoutEffect(() => {
    activeSource.current = source;
    return () => {
      activeSource.current = null;
    };
  }, [source]);
  const autoplayAllowed = autoPlay && !saving;
  const poster = renditions.find((rendition) => rendition.variant === 'POSTER')?.url;
  const ratio = media.width && media.height ? media.width / media.height : 16 / 9;
  const captions = media.captions ?? [];
  const nativeTracks = nativeHls === true && !manifestSubtitles && captions.length > 0;

  useEffect(() => () => destroy.current?.(), []);

  useEffect(() => {
    const video = videoRef.current;
    setNativeHls(video ? video.canPlayType('application/vnd.apple.mpegurl') !== '' : false);
  }, []);

  /** Native HLS only: does the browser list subtitle tracks that none of our <track> elements created? */
  const detectManifestSubtitles = (video: HTMLVideoElement) => {
    if (nativeHls !== true || manifestSubtitles) {
      return;
    }
    const ours = new Set(
      Array.from(video.querySelectorAll('track')).map((element) => element.track),
    );
    const fromPlaylist = Array.from(video.textTracks).some(
      (track) => (track.kind === 'subtitles' || track.kind === 'captions') && !ours.has(track),
    );
    if (fromPlaylist) {
      setManifestSubtitles(true);
    }
  };

  const attach = async (explicitRetry = false): Promise<boolean> => {
    const video = videoRef.current;
    if (!video || !master || activeSource.current !== source) {
      return false;
    }
    if (attached.current === video) {
      return true;
    }
    if (failedSource.current === source && !explicitRetry) {
      return false;
    }
    if (attaching.current?.video === video && attaching.current.source === source) {
      return attaching.current.ready;
    }
    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = saving ? (lowestRung(renditions) ?? master) : master;
      attached.current = video;
      return true;
    }

    const ready = import('hls.js').then(
      ({ default: Hls }) => {
        // The player may have been removed while the lazy chunk loaded (e.g. after leaving a story).
        if (videoRef.current !== video || activeSource.current !== source) return false;
        failedSource.current = null;
        setStartupFailure((current) => (current === source ? null : current));
        if (!Hls.isSupported()) {
          setError('This browser can’t play this video.');
          return false;
        }
        // hls.js reads the playlist's SUBTITLES group and adds native text tracks for it, so it is the only source of
        // caption tracks on this path (see the class comment). Stated explicitly rather than left to defaults.
        const hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
          capLevelToPlayerSize: !saving,
          enableWebVTT: true,
          renderTextTracksNatively: true,
          // Data saver: start on the lowest rung and buffer less ahead of the playhead.
          ...(saving ? { startLevel: 0, maxBufferLength: 10, maxMaxBufferLength: 20 } : {}),
        });
        if (saving) {
          // Held at the lowest rung for the whole session, not just the start: ABR would otherwise climb.
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            hls.autoLevelCapping = 0;
          });
        }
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
        attached.current = video;
        return true;
      },
      () => {
        // A module download failed before an HLS player existed. Never call loadSource here and
        // do not let a reel automatically retry when it leaves and re-enters the viewport.
        if (videoRef.current === video && activeSource.current === source) {
          failedSource.current = source;
          setStartupFailure(source);
        }
        return false;
      },
    );
    const pending = { video, source, ready };
    attaching.current = pending;
    try {
      return await ready;
    } finally {
      if (attaching.current === pending) attaching.current = null;
    }
  };

  async function retryPlayer() {
    const video = videoRef.current;
    if (!video || failedSource.current !== source || retryLock.current === source) return;
    retryLock.current = source;
    setRetrying(source);
    watch.current.requestedAt = performance.now();
    watch.current.autoplayed = false;
    try {
      if (await attach(true)) {
        if (videoRef.current === video && activeSource.current === source) {
          await video.play().catch(() => undefined);
        }
      }
    } finally {
      if (retryLock.current === source) retryLock.current = null;
      if (activeSource.current === source) setRetrying(null);
    }
  }

  useEffect(() => {
    if (!autoplayAllowed) {
      return;
    }
    const video = videoRef.current;
    if (!video) {
      return;
    }
    // Reels: play while mostly on screen, pause when scrolled away. Only the latest visible
    // entry can start playback after an asynchronous attachment.
    let intent = 0;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const currentIntent = ++intent;
          if (entry.isIntersecting) {
            if (failedSource.current === source) continue;
            watch.current.requestedAt = performance.now();
            watch.current.autoplayed = true;
            void attach().then((ok) => {
              if (ok && currentIntent === intent && videoRef.current === video) {
                return video.play().catch(() => undefined);
              }
            });
          } else {
            video.pause();
          }
        }
      },
      { threshold: 0.7 },
    );
    observer.observe(video);
    return () => {
      intent++;
      observer.disconnect();
    };
    // attach is stable for the life of this element.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoplayAllowed, source]);

  /** Progress, the quartile marks, completion and replays, from the element's own clock. */
  const onTime = (video: HTMLVideoElement) => {
    const state = watch.current;
    const time = video.currentTime;
    const delta = time - state.lastTime;
    if (delta > 0 && delta < 2) {
      state.watchedMs += delta * 1000;
    }
    if (state.completedThisLoop && time < state.lastTime && time < 1) {
      // Wrapped around (a looping reel) or restarted after the end: a replay, with fresh marks.
      state.completedThisLoop = false;
      state.marks.clear();
      state.replays += 1;
      track('video_replayed', { itemId, replayIndex: state.replays });
    }
    state.lastTime = time;
    if (!(video.duration > 0)) {
      return;
    }
    const fraction = time / video.duration;
    const watchedMs = Math.round(state.watchedMs);
    for (const [mark, name] of QUARTILES) {
      if (fraction >= mark && !state.marks.has(mark)) {
        state.marks.add(mark);
        track(name, { itemId, watchedMs });
      }
    }
    if (fraction >= 0.98) {
      finish();
    }
  };

  const finish = () => {
    const state = watch.current;
    if (state.completedThisLoop || !state.started) {
      return;
    }
    state.completedThisLoop = true;
    track('video_completed', {
      itemId,
      watchedMs: Math.round(state.watchedMs),
      loopCount: state.completions,
    });
    state.completions += 1;
  };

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
      {/*
        Captions are the author's to add, so many videos have none; when they do, they are rendered as
        `subtitles` tracks (or by hls.js from the playlist), which this lint rule does not recognise.
      */}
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
        onPlaying={() => {
          const state = watch.current;
          if (state.started) {
            return;
          }
          state.started = true;
          track('video_started', {
            itemId,
            autoplay: state.autoplayed,
            isMetered: isMeteredConnection(),
            ...(state.requestedAt > 0
              ? { startupMs: Math.round(performance.now() - state.requestedAt) }
              : {}),
          });
        }}
        onEnded={finish}
        muted={muted}
        // The .vtt links are on the API's origin; a <track> across origins loads only in CORS mode.
        // Fixed once mounted rather than following `nativeTracks`, so it never changes under a loaded stream.
        crossOrigin={nativeHls === true && captions.length > 0 ? 'anonymous' : undefined}
        aria-label={media.altText ?? 'Video'}
        onLoadedMetadata={(event) => detectManifestSubtitles(event.currentTarget)}
        onPlay={(event) => {
          if (attached.current !== event.currentTarget) {
            // The first press: attach the stream, then play it.
            watch.current.requestedAt = performance.now();
            const video = event.currentTarget;
            video.pause();
            void attach().then((ok) => {
              if (ok && videoRef.current === video) return video.play().catch(() => undefined);
            });
            return;
          }
          onPlay?.();
        }}
        onTimeUpdate={(event) => {
          const video = event.currentTarget;
          onTime(video);
          if (onProgress && video.duration > 0) {
            onProgress(video.currentTime / video.duration);
          }
        }}
      >
        {nativeTracks
          ? captions.map((caption) => (
              <track
                key={caption.language}
                kind="subtitles"
                src={caption.url}
                srcLang={caption.language}
                label={caption.label}
              />
            ))
          : null}
      </video>
      {startupFailure === source ? (
        <div className="absolute inset-x-8 bottom-48 rounded-sm bg-surface/95 px-8 py-4 text-xs text-text">
          <p role="alert">{t('videoStartup.unavailable')}</p>
          <button
            type="button"
            className="nx-btn-secondary mt-4"
            disabled={retrying === source}
            aria-busy={retrying === source}
            onClick={() => void retryPlayer()}
          >
            {t('videoStartup.retry')}
          </button>
        </div>
      ) : null}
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
