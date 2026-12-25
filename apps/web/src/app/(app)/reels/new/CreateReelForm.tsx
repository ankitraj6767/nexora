'use client';

import { useCallback, useEffect, useRef, useState, useTransition } from 'react';
import { SingleMediaPicker, type PickedMedia } from '../../SingleMediaPicker';
import { publishReel } from '../../shortvideo-actions';
import { readMedia } from '../../media-actions';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';

const MAX_SECONDS = 180;

const AUDIENCES: { value: string; label: MessageKey }[] = [
  { value: 'PUBLIC', label: 'composer.audiences.PUBLIC' },
  { value: 'FOLLOWERS', label: 'composer.audiences.FOLLOWERS' },
  { value: 'FRIENDS', label: 'composer.audiences.FRIENDS' },
];

/** Choose a video (up to three minutes), caption it, publish. Transcoding continues after publishing. */
export function CreateReelForm({ viewerId, handle }: { viewerId: string; handle: string }) {
  const t = useT();
  const [picked, setPicked] = useState<PickedMedia | null>(null);
  const [uploading, setUploading] = useState(false);
  const [caption, setCaption] = useState('');
  const [audience, setAudience] = useState<string>('PUBLIC');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [confirmedPostId, setConfirmedPostId] = useState<string | null>(null);
  const submitState = useRef<'idle' | 'pending' | 'unconfirmed' | 'confirmed'>('idle');
  const draftVersion = useRef(0);
  const mounted = useRef(false);
  const selection = useRef<PickedMedia | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      draftVersion.current += 1;
    };
  }, []);

  const onChange = useCallback((next: PickedMedia | null, busy: boolean) => {
    if (next?.assetId !== selection.current?.assetId || next?.alt !== selection.current?.alt) {
      draftVersion.current += 1;
    }
    selection.current = next;
    setPicked(next);
    setUploading(busy);
  }, []);

  const tooLong = (picked?.durationMs ?? 0) > MAX_SECONDS * 1000;

  const [checking, setChecking] = useState(false);

  /**
   * The length the browser measured, or — when it could not decode the file — the server's own probe, which
   * arrives once transcoding starts. Waits up to two minutes for it.
   */
  const lengthOf = async (media: PickedMedia, isCurrent: () => boolean): Promise<number | null> => {
    if (media.durationMs) {
      return media.durationMs;
    }
    setChecking(true);
    try {
      for (let attempt = 0; attempt < 60 && isCurrent(); attempt += 1) {
        let read: Awaited<ReturnType<typeof readMedia>>;
        try {
          read = await readMedia(media.assetId);
        } catch {
          // A transport failure before publication is a failed check, not a failed publish.
          return null;
        }
        if (!isCurrent()) {
          return null;
        }
        if (read.media?.durationMs) {
          return read.media.durationMs;
        }
        if (read.media?.status === 'REJECTED' || read.media?.status === 'FAILED') {
          return null;
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      return null;
    } finally {
      if (mounted.current) setChecking(false);
    }
  };

  const publish = () => {
    if (!picked || uploading || tooLong || submitState.current !== 'idle') {
      return;
    }
    submitState.current = 'pending';
    setError(null);
    const version = draftVersion.current;
    const isCurrent = () => mounted.current && draftVersion.current === version;
    startTransition(async () => {
      const durationMs = await lengthOf(picked, isCurrent);
      if (!isCurrent()) {
        submitState.current = 'idle';
        return;
      }
      if (!durationMs) {
        submitState.current = 'idle';
        setError(t('reels.readError'));
        return;
      }
      if (durationMs > MAX_SECONDS * 1000) {
        submitState.current = 'idle';
        setError(t('reels.tooLong', { minutes: MAX_SECONDS / 60 }));
        return;
      }
      try {
        const result = await publishReel({
          expectedViewerId: viewerId,
          mediaAssetId: picked.assetId,
          durationMs,
          caption,
          audience,
          altText: picked.alt,
        });
        if (!mounted.current) return;
        if (!isCurrent()) {
          submitState.current = 'unconfirmed';
          setUnconfirmed(true);
          setError(t('reels.publishUnconfirmed'));
          return;
        }
        if (!result.ok) {
          submitState.current = result.unconfirmed ? 'unconfirmed' : 'idle';
          setUnconfirmed(result.unconfirmed === true);
          setError(result.error);
          return;
        }
        submitState.current = 'confirmed';
        setConfirmedPostId(result.postId);
        // The public reels wall excludes private-audience videos. Open the exact companion
        // post instead, with a fresh authorized read and real current processing state.
        window.location.assign(`/p/${encodeURIComponent(result.postId)}`);
      } catch {
        if (!mounted.current) return;
        if (submitState.current === 'confirmed') return;
        submitState.current = 'unconfirmed';
        setUnconfirmed(true);
        setError(t('reels.publishUnconfirmed'));
      }
    });
  };

  return (
    <div className="space-y-16">
      <fieldset
        disabled={pending || unconfirmed || confirmedPostId !== null}
        className="space-y-16 min-w-0"
      >
        <SingleMediaPicker
          photos={false}
          videos={true}
          label={t('reels.chooseVideo')}
          onChange={onChange}
        />
        {tooLong ? (
          <p role="alert" className="text-sm text-danger">
            {t('reels.tooLong', { minutes: MAX_SECONDS / 60 })}
          </p>
        ) : null}
        <div>
          <label htmlFor="reel-caption" className="nx-label">
            {t('reels.caption')}
          </label>
          <textarea
            id="reel-caption"
            rows={3}
            maxLength={2000}
            className="nx-input resize-y"
            value={caption}
            onChange={(event) => {
              draftVersion.current += 1;
              setCaption(event.target.value);
            }}
          />
        </div>
        <div>
          <label htmlFor="reel-audience" className="nx-label">
            {t('reels.whoCanSee')}
          </label>
          <select
            id="reel-audience"
            className="nx-input"
            value={audience}
            onChange={(event) => {
              draftVersion.current += 1;
              setAudience(event.target.value);
            }}
          >
            {AUDIENCES.map((option) => (
              <option key={option.value} value={option.value}>
                {t(option.label)}
              </option>
            ))}
          </select>
        </div>
      </fieldset>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {unconfirmed ? (
        <a
          href={`/u/${encodeURIComponent(handle)}?tab=reels`}
          target="_blank"
          rel="noopener noreferrer"
          className="nx-focusable underline text-sm"
        >
          {t('reels.reviewPublishedReels')}
        </a>
      ) : null}
      {confirmedPostId ? (
        <a
          href={`/p/${encodeURIComponent(confirmedPostId)}`}
          className="nx-focusable underline text-sm"
        >
          {t('reels.openPost')}
        </a>
      ) : null}
      <div className="flex justify-end">
        <button
          type="button"
          className="nx-btn-primary"
          disabled={
            !picked || tooLong || pending || uploading || unconfirmed || confirmedPostId !== null
          }
          onClick={publish}
        >
          <span aria-live="polite">
            {checking
              ? t('reels.checking')
              : pending
                ? t('reels.publishing')
                : uploading
                  ? t('composer.uploading')
                  : t('reels.publish')}
          </span>
        </button>
      </div>
    </div>
  );
}
