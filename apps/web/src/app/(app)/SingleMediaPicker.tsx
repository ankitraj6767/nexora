'use client';

import { useEffect, useRef, useState } from 'react';
import { ACCEPTED_IMAGE_TYPES, ACCEPTED_VIDEO_TYPES } from '@/lib/upload-client';
import { AttachmentTray } from './AttachmentTray';
import { useAttachments, type Attachment } from './useAttachments';

/**
 * One photo or video, uploaded as soon as it is chosen: the picker for stories and reels.
 *
 * Reports the finished upload (asset id, whether it is a video, and a video's length as the browser measured it)
 * through `onChange`, and `null` while there is nothing usable.
 */
export interface PickedMedia {
  assetId: string;
  video: boolean;
  /** Measured locally from the file, for surfaces that need it before the server has probed it. */
  durationMs?: number;
  /** The description typed in the tray; saved by the caller when it publishes. */
  alt: string;
}

export function SingleMediaPicker({
  photos,
  videos,
  label,
  onChange,
}: {
  photos: boolean;
  videos: boolean;
  label: string;
  onChange: (picked: PickedMedia | null, busy: boolean) => void;
}) {
  const attachments = useAttachments(1, { allowVideo: videos });
  const fileRef = useRef<HTMLInputElement>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [durationMs, setDurationMs] = useState<number | undefined>(undefined);
  // 'pending' until the browser has tried to read the length; 'unknown' when it cannot decode the file (the
  // server's probe is then the only measurement, and callers that need a length wait for it).
  const [measured, setMeasured] = useState<'pending' | 'done' | 'unknown'>('pending');
  const item: Attachment | undefined = attachments.items[0];

  // A video's length, read from the local file; the server's own probe replaces it after transcoding.
  useEffect(() => {
    setDurationMs(undefined);
    setMeasured('pending');
    if (!item?.video) {
      return;
    }
    const probe = document.createElement('video');
    probe.preload = 'metadata';
    probe.onloadedmetadata = () => {
      if (Number.isFinite(probe.duration)) {
        setDurationMs(Math.round(probe.duration * 1000));
        setMeasured('done');
      } else {
        setMeasured('unknown');
      }
    };
    probe.onerror = () => setMeasured('unknown');
    const giveUp = window.setTimeout(
      () => setMeasured((current) => (current === 'pending' ? 'unknown' : current)),
      5000,
    );
    probe.src = item.preview;
    return () => {
      window.clearTimeout(giveUp);
      probe.removeAttribute('src');
    };
  }, [item?.preview, item?.video]);

  useEffect(() => {
    const assetId = item?.state === 'done' ? item.assetId : undefined;
    const ready = Boolean(assetId) && (!item?.video || measured !== 'pending');
    onChange(
      ready && item && assetId
        ? {
            assetId,
            video: item.video,
            alt: item.alt,
            ...(durationMs ? { durationMs } : {}),
          }
        : null,
      Boolean(item) && !ready && item?.state !== 'failed',
    );
  }, [item, durationMs, measured, onChange]);

  const accept = [...(photos ? ACCEPTED_IMAGE_TYPES : []), ...(videos ? ACCEPTED_VIDEO_TYPES : [])];

  return (
    <div>
      <input
        ref={fileRef}
        id="single-media"
        type="file"
        accept={accept.join(',')}
        className="sr-only"
        aria-label={label}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []).filter(
            (file) => videos || !file.type.startsWith('video/'),
          );
          setErrors(attachments.add(files));
          event.target.value = '';
        }}
      />
      {!item ? (
        <button type="button" className="nx-btn-secondary" onClick={() => fileRef.current?.click()}>
          {label}
        </button>
      ) : null}
      <AttachmentTray
        items={attachments.items}
        onRemove={attachments.remove}
        onRetry={attachments.retry}
        onMove={attachments.move}
        onAlt={attachments.setAlt}
      />
      {errors.length > 0 ? (
        <ul role="alert" className="mt-8 space-y-2 text-xs text-danger">
          {errors.map((error) => (
            <li key={error}>{error}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
