'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { ImageLike } from '@/lib/types';
import { ACCEPTED_IMAGE_TYPES } from '@/lib/upload-client';
import { Avatar } from '../../Avatar';
import { useAttachments } from '../../useAttachments';
import { updateProfileImage } from '../settings-actions';

function coverUrl(cover: ImageLike | null | undefined): string | undefined {
  if (cover?.status !== 'READY') {
    return undefined;
  }
  const renditions = cover.renditions ?? [];
  return (
    renditions.find((rendition) => rendition.variant === 'MEDIUM')?.url ??
    renditions[renditions.length - 1]?.url
  );
}

/**
 * One image slot — avatar or cover — with the same upload path as the composer: straight to storage, then
 * attached to the profile once complete. The previous image is replaced only after the new one has uploaded,
 * so a failed upload never leaves somebody with no avatar.
 */
export function ProfileImageSlot({
  slot,
  current,
  displayName,
  onAttached,
}: {
  slot: 'avatar' | 'cover';
  current: ImageLike | null | undefined;
  displayName: string;
  /** Called once the new image is attached to the profile (onboarding advances on it). */
  onAttached?: () => void;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const upload = useAttachments(1);
  const { items, clear } = upload;
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const label = slot === 'avatar' ? 'profile photo' : 'cover image';
  const attaching = useRef<string | null>(null);

  const item = items[0];
  useEffect(() => {
    if (item?.state !== 'done' || !item.assetId || attaching.current === item.assetId) {
      return;
    }
    const assetId = item.assetId;
    attaching.current = assetId;
    startTransition(async () => {
      const result = await updateProfileImage(slot, assetId);
      if (!result.ok) {
        setError(result.error ?? `We could not update your ${label}.`);
        return;
      }
      clear();
      setNotice(
        `Your ${label} was updated. It can take a few seconds to appear while it’s processed.`,
      );
      router.refresh();
      onAttached?.();
    });
  }, [item, slot, label, clear, router, onAttached]);

  const remove = () => {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await updateProfileImage(slot, null);
      if (!result.ok) {
        setError(result.error ?? `We could not remove your ${label}.`);
        return;
      }
      setNotice(`Your ${label} was removed.`);
      router.refresh();
    });
  };

  const busy = pending || item?.state === 'uploading' || item?.state === 'finishing';
  const preview = item?.preview;
  const hasImage = Boolean(current);
  const processing = hasImage && current?.status !== 'READY';

  return (
    <div className="space-y-8">
      <p className="text-sm font-medium text-text">
        {slot === 'avatar' ? 'Profile photo' : 'Cover image'}
      </p>
      {slot === 'avatar' ? (
        preview ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={preview} alt="" className="size-96 rounded-full object-cover opacity-70" />
        ) : (
          <Avatar displayName={displayName} size="xl" image={current} />
        )
      ) : (
        <div
          className="h-96 w-full overflow-hidden rounded-md bg-accent-subtle bg-cover bg-center"
          style={
            preview || coverUrl(current)
              ? { backgroundImage: `url("${preview ?? coverUrl(current)}")` }
              : undefined
          }
          aria-hidden="true"
        />
      )}
      {processing ? (
        <p className="text-xs text-text-muted">Processing… refresh in a moment to see it.</p>
      ) : null}
      {item?.state === 'uploading' ? (
        <p aria-live="polite" className="text-xs text-text-muted">
          Uploading… {Math.round(item.progress * 100)}%
        </p>
      ) : null}
      {item?.state === 'failed' ? (
        <p role="alert" className="text-xs text-danger">
          {item.error}{' '}
          <button
            type="button"
            className="nx-focusable rounded-sm text-accent-text hover:underline"
            onClick={() => upload.retry(item.localId)}
          >
            Retry
          </button>
        </p>
      ) : null}
      <input
        ref={input}
        id={`${slot}-file`}
        type="file"
        accept={ACCEPTED_IMAGE_TYPES.join(',')}
        className="sr-only"
        aria-label={`Choose a ${label}`}
        onChange={(event) => {
          setError(null);
          setNotice(null);
          const file = event.target.files?.[0];
          event.target.value = '';
          if (!file) {
            return;
          }
          if (item) {
            upload.remove(item.localId);
          }
          attaching.current = null;
          const problems = upload.add([file]);
          if (problems.length > 0) {
            setError(problems.join(' '));
          }
        }}
      />
      <div className="flex flex-wrap gap-8">
        <button
          type="button"
          className="nx-btn-secondary"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          {hasImage ? `Change ${label}` : `Add ${label}`}
        </button>
        {hasImage ? (
          <button type="button" className="nx-btn-ghost" disabled={busy} onClick={remove}>
            Remove
          </button>
        ) : null}
      </div>
      <div aria-live="polite">
        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        ) : notice ? (
          <p className="text-xs text-text-muted">{notice}</p>
        ) : null}
      </div>
    </div>
  );
}

export function ProfileImages({
  avatar,
  cover,
  displayName,
}: {
  avatar: ImageLike | null | undefined;
  cover: ImageLike | null | undefined;
  displayName: string;
}) {
  return (
    <section
      aria-label="Profile images"
      className="nx-card grid gap-24 p-16 sm:grid-cols-[auto_1fr]"
    >
      <ProfileImageSlot slot="avatar" current={avatar} displayName={displayName} />
      <ProfileImageSlot slot="cover" current={cover} displayName={displayName} />
      <p className="text-xs text-text-muted sm:col-span-2">
        JPEG or PNG, up to 25 MB. Anyone who can see your profile can see these.
      </p>
    </section>
  );
}
