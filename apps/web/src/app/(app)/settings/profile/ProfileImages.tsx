'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { ImageLike } from '@/lib/types';
import { ACCEPTED_IMAGE_TYPES } from '@/lib/upload-client';
import { Avatar } from '../../Avatar';
import { useAttachments } from '../../useAttachments';
import { useT } from '@/i18n/client';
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
  expectedUserId,
  onAttached,
}: {
  slot: 'avatar' | 'cover';
  current: ImageLike | null | undefined;
  displayName: string;
  expectedUserId?: string;
  /** Called once the new image is attached to the profile (onboarding advances on it). */
  onAttached?: () => void;
}) {
  const t = useT();
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const upload = useAttachments(1);
  const { items, clear } = upload;
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const label = t(
    slot === 'avatar' ? 'settings.profilePage.avatarLabel' : 'settings.profilePage.coverLabel',
  );
  const attaching = useRef<string | null>(null);

  const item = items[0];
  useEffect(() => {
    if (item?.state !== 'done' || !item.assetId || attaching.current === item.assetId) {
      return;
    }
    const assetId = item.assetId;
    attaching.current = assetId;
    startTransition(async () => {
      const result = await updateProfileImage(slot, assetId, expectedUserId);
      if (!result.ok) {
        setError(result.error ?? t('settings.profilePage.updateFailed', { label }));
        return;
      }
      clear();
      setNotice(t('settings.profilePage.updated', { label }));
      router.refresh();
      onAttached?.();
    });
  }, [item, slot, expectedUserId, label, clear, router, onAttached, t]);

  const remove = () => {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await updateProfileImage(slot, null, expectedUserId);
      if (!result.ok) {
        setError(result.error ?? t('settings.profilePage.removeFailed', { label }));
        return;
      }
      setNotice(t('settings.profilePage.removed', { label }));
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
        {t(
          slot === 'avatar'
            ? 'settings.profilePage.avatarTitle'
            : 'settings.profilePage.coverTitle',
        )}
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
        <p className="text-xs text-text-muted">{t('settings.profilePage.processing')}</p>
      ) : null}
      {item?.state === 'uploading' ? (
        <p aria-live="polite" className="text-xs text-text-muted">
          {t('captions.uploading', { percent: Math.round(item.progress * 100) })}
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
            {t('settings.profilePage.retry')}
          </button>
        </p>
      ) : null}
      <input
        ref={input}
        id={`${slot}-file`}
        type="file"
        accept={ACCEPTED_IMAGE_TYPES.join(',')}
        className="sr-only"
        aria-label={t('settings.profilePage.choose', { label })}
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
          {hasImage
            ? t('settings.profilePage.change', { label })
            : t('settings.profilePage.add', { label })}
        </button>
        {hasImage ? (
          <button type="button" className="nx-btn-ghost" disabled={busy} onClick={remove}>
            {t('common.remove')}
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
  expectedUserId,
}: {
  avatar: ImageLike | null | undefined;
  cover: ImageLike | null | undefined;
  displayName: string;
  expectedUserId?: string;
}) {
  const t = useT();
  return (
    <section
      aria-label={t('settings.profilePage.imagesLabel')}
      className="nx-card grid gap-24 p-16 sm:grid-cols-[auto_1fr]"
    >
      <ProfileImageSlot
        slot="avatar"
        current={avatar}
        displayName={displayName}
        expectedUserId={expectedUserId}
      />
      <ProfileImageSlot
        slot="cover"
        current={cover}
        displayName={displayName}
        expectedUserId={expectedUserId}
      />
      <p className="text-xs text-text-muted sm:col-span-2">
        {t('settings.profilePage.imagesHelp')}
      </p>
    </section>
  );
}
