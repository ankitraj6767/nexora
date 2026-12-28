'use client';

import { useEffect, useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import type { MediaView, CommentGifConfig, MediaRendition } from '@/lib/types';
import { exactCommentGif } from '@/lib/comment-receipt';
import type { GifPicker } from '@/app/(app)/composer/GifPicker';
import type { useCommentSubmission } from './useCommentSubmission';

/** GIFs never autoplay. The authorized static rendition is the default; an explicit Play/Pause control
 * works with reduced motion and data saving, and a provider preview is never a comment attachment. */
export function CommentGif({ media, unavailable }: { media?: MediaView; unavailable?: true }) {
  const t = useT();
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  if (unavailable || !media || !exactCommentGif(media, media.id)) {
    return unavailable || media ? (
      <p className="text-xs text-text-muted">{t('comments.gifUnavailable')}</p>
    ) : null;
  }
  const usable = (r: MediaRendition) =>
    !!r &&
    typeof r.url === 'string' &&
    /^https?:\/\//.test(r.url) &&
    Number.isFinite(Date.parse(r.expiresAt));
  const original = media.renditions?.find(
    (r) => usable(r) && r.variant === 'ORIGINAL' && r.contentType === 'image/gif',
  );
  const thumb = media.renditions?.find(
    (r) =>
      usable(r) &&
      r.variant === 'THUMB' &&
      ['image/png', 'image/jpeg'].includes(r.contentType ?? ''),
  );
  const chosen = playing ? original : thumb;
  if (failed) return <p className="text-xs text-text-muted">{t('comments.gifUnavailable')}</p>;
  return (
    <div className="mt-8 max-w-[18rem] space-y-4">
      {chosen?.url ? (
        // Signed, viewer-authorized source; no optimizer cache or provider URL.
        // onError is a resource-load notification, not an interaction.
        // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/no-noninteractive-element-interactions
        <img
          src={chosen.url}
          alt={media.altText?.trim() ? media.altText : t('comments.gifLabel')}
          loading="lazy"
          referrerPolicy="no-referrer"
          width={chosen.width}
          height={chosen.height}
          className="max-h-56 w-auto max-w-full rounded-md object-contain"
          onError={() => setFailed(true)}
        />
      ) : null}
      <button
        type="button"
        className="nx-btn-secondary text-xs"
        aria-pressed={playing}
        onClick={() => setPlaying(!playing)}
      >
        {playing ? t('comments.gifPause') : t('comments.gifPlay')}
      </button>
    </div>
  );
}

export function CommentGifAttachment({
  postId,
  viewerId,
  submission,
  capabilities,
}: {
  postId: string;
  viewerId?: string;
  submission: ReturnType<typeof useCommentSubmission>;
  capabilities?: CommentGifConfig | null;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [Picker, setPicker] = useState<typeof GifPicker | null>(null);
  const [pickerState, setPickerState] = useState<'mounting' | 'idle' | 'loading' | 'failed'>(
    'mounting',
  );
  const loading = useRef(false),
    mounted = useRef(false),
    allowed = useRef(false);
  useEffect(() => {
    mounted.current = true;
    setPickerState('idle');
    return () => {
      mounted.current = false;
    };
  }, []);
  const file = useRef<HTMLInputElement>(null);
  const scope = useRef({ postId, viewerId });
  const ownerMatches =
    submission.ownerMatches &&
    scope.current.postId === postId &&
    scope.current.viewerId === viewerId;
  allowed.current = ownerMatches && !!capabilities && !submission.frozen;
  async function openPicker() {
    if (!mounted.current || !allowed.current || loading.current) return;
    if (Picker) {
      setOpen(true);
      return;
    }
    loading.current = true;
    setPickerState('loading');
    try {
      // This provider/search dialog is never part of the initial post/comment page.
      // Once opened it stays mounted so closing/reopening keeps its existing query state.
      const loaded = await import('@/app/(app)/composer/GifPicker');
      if (mounted.current && allowed.current) {
        setPicker(() => loaded.GifPicker);
        setOpen(true);
      }
      if (mounted.current) setPickerState('idle');
    } catch {
      if (mounted.current) setPickerState('failed');
    } finally {
      loading.current = false;
    }
  }
  if (!ownerMatches || (!capabilities && !submission.gifAssetId && !submission.gifError))
    return null;
  const hasAttempt = !!submission.gifAssetId || submission.gifError;
  return (
    <div className="mt-8 space-y-6">
      {hasAttempt ? (
        <>
          {submission.gifReady && submission.gif ? (
            <CommentGif key={submission.gif.id} media={submission.gif} />
          ) : (
            <p role="status" className="text-xs text-text-muted">
              {submission.gifError ? t('comments.gifUnconfirmed') : t('comments.gifPreparing')}
            </p>
          )}
          {submission.gifAssetId && !submission.gifReady ? (
            <button
              type="button"
              className="nx-btn-secondary text-xs"
              disabled={submission.frozen}
              onClick={submission.checkGif}
            >
              {t('comments.gifCheck')}
            </button>
          ) : null}
          <button
            type="button"
            className="nx-btn-ghost text-xs"
            disabled={submission.frozen}
            onClick={submission.removeGif}
          >
            {t('comments.gifRemove')}
          </button>
        </>
      ) : capabilities ? (
        <button
          type="button"
          className="nx-btn-secondary text-xs"
          disabled={submission.frozen || pickerState === 'mounting'}
          aria-busy={pickerState === 'loading'}
          onClick={() => void openPicker()}
        >
          {t('comments.gifAdd')}
        </button>
      ) : null}
      {submission.gifBusy && !hasAttempt ? <p role="status">{t('comments.gifPreparing')}</p> : null}
      {capabilities && pickerState === 'loading' ? (
        <p role="status">{t('gifPicker.loading')}</p>
      ) : null}
      {capabilities && pickerState === 'failed' ? (
        <p role="alert">{t('gifPicker.loadError')}</p>
      ) : null}
      {capabilities ? (
        <>
          <input
            ref={file}
            type="file"
            accept="image/gif,.gif"
            hidden
            onChange={(event) => {
              const selected = event.target.files?.[0];
              event.target.value = '';
              if (selected) submission.acquireGif(selected);
            }}
          />
          {Picker ? (
            <Picker
              open={open && !submission.frozen}
              onClose={() => setOpen(false)}
              searchEnabled={capabilities.searchEnabled}
              provider={capabilities.provider}
              onChooseFile={() => file.current?.click()}
              onPick={(gif) => submission.acquireGif(undefined, gif.id)}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}
