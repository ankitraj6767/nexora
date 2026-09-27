'use client';

import { useCallback, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { SingleMediaPicker, type PickedMedia } from '../../SingleMediaPicker';
import { publishReel } from '../../shortvideo-actions';
import { readMedia } from '../../media-actions';

const MAX_SECONDS = 180;

const AUDIENCES = [
  { value: 'PUBLIC', label: 'Public' },
  { value: 'FOLLOWERS', label: 'Followers' },
  { value: 'FRIENDS', label: 'Friends' },
] as const;

/** Choose a video (up to three minutes), caption it, publish. Transcoding continues after publishing. */
export function CreateReelForm() {
  const router = useRouter();
  const [picked, setPicked] = useState<PickedMedia | null>(null);
  const [uploading, setUploading] = useState(false);
  const [caption, setCaption] = useState('');
  const [audience, setAudience] = useState<string>('PUBLIC');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const onChange = useCallback((next: PickedMedia | null, busy: boolean) => {
    setPicked(next);
    setUploading(busy);
  }, []);

  const tooLong = (picked?.durationMs ?? 0) > MAX_SECONDS * 1000;

  const [checking, setChecking] = useState(false);

  /**
   * The length the browser measured, or — when it could not decode the file — the server's own probe, which
   * arrives once transcoding starts. Waits up to two minutes for it.
   */
  const lengthOf = async (media: PickedMedia): Promise<number | null> => {
    if (media.durationMs) {
      return media.durationMs;
    }
    setChecking(true);
    try {
      for (let attempt = 0; attempt < 60; attempt += 1) {
        const read = await readMedia(media.assetId);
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
      setChecking(false);
    }
  };

  const publish = () => {
    if (!picked) {
      return;
    }
    setError(null);
    startTransition(async () => {
      const durationMs = await lengthOf(picked);
      if (!durationMs) {
        setError('We couldn’t read that video. Try a different file.');
        return;
      }
      if (durationMs > MAX_SECONDS * 1000) {
        setError(`Reels can be up to ${MAX_SECONDS / 60} minutes. Choose a shorter video.`);
        return;
      }
      const result = await publishReel({
        mediaAssetId: picked.assetId,
        durationMs,
        caption,
        audience,
        altText: picked.alt,
      });
      if (!result.ok) {
        setError(result.error ?? 'We could not publish your reel.');
        return;
      }
      router.push('/reels');
    });
  };

  return (
    <div className="space-y-16">
      <SingleMediaPicker photos={false} videos={true} label="Choose a video" onChange={onChange} />
      {tooLong ? (
        <p role="alert" className="text-sm text-danger">
          Reels can be up to {MAX_SECONDS / 60} minutes. Choose a shorter video.
        </p>
      ) : null}
      <div>
        <label htmlFor="reel-caption" className="nx-label">
          Caption
        </label>
        <textarea
          id="reel-caption"
          rows={3}
          maxLength={2000}
          className="nx-input resize-y"
          value={caption}
          onChange={(event) => setCaption(event.target.value)}
        />
      </div>
      <div>
        <label htmlFor="reel-audience" className="nx-label">
          Who can see it
        </label>
        <select
          id="reel-audience"
          className="nx-input"
          value={audience}
          onChange={(event) => setAudience(event.target.value)}
        >
          {AUDIENCES.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end">
        <button
          type="button"
          className="nx-btn-primary"
          disabled={!picked || tooLong || pending || uploading}
          onClick={publish}
        >
          <span aria-live="polite">
            {checking
              ? 'Checking video…'
              : pending
                ? 'Publishing…'
                : uploading
                  ? 'Uploading…'
                  : 'Publish reel'}
          </span>
        </button>
      </div>
    </div>
  );
}
