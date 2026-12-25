'use client';

import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';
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
  expectedMediaId,
  binding,
  onAttached,
}: {
  slot: 'avatar' | 'cover';
  current: ImageLike | null | undefined;
  displayName: string;
  expectedUserId: string;
  expectedMediaId: string | null;
  binding: string;
  /** Called once the new image is attached to the profile (onboarding advances on it). */
  onAttached?: () => void;
}) {
  const t = useT();
  const ownerScope = useMemo(
    () => ({ userId: expectedUserId, binding }),
    [expectedUserId, binding],
  );
  const input = useRef<HTMLInputElement>(null);
  const upload = useAttachments(1, { ownerScope });
  const { items, clear } = upload;
  const [presented, setPresented] = useState({ assetId: expectedMediaId, image: current ?? null });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [pending, startTransition] = useTransition();
  const selectionLock = useRef(false);
  const actionLock = useRef(false);
  const retiredRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, [expectedUserId, binding]);
  const attaching = useRef<string | null>(null);
  const label = t(
    slot === 'avatar' ? 'settings.profilePage.avatarLabel' : 'settings.profilePage.coverLabel',
  );
  const item = items[0];
  const retired = blocked || item?.retryBlocked === true;
  const busy =
    choosing ||
    pending ||
    item?.state === 'uploading' ||
    item?.state === 'finishing' ||
    item?.state === 'done';
  const preview = retired ? undefined : item?.preview;
  const hasImage = presented.assetId !== null;
  const processing = hasImage && presented.image?.status !== 'READY';
  useEffect(() => {
    if (
      item?.state !== 'done' ||
      !item.assetId ||
      actionLock.current ||
      retiredRef.current ||
      attaching.current === item.assetId ||
      !mounted.current
    )
      return;
    const assetId = item.assetId;
    attaching.current = assetId;
    actionLock.current = true;
    startTransition(async () => {
      const retire = () => {
        if (!mounted.current) return;
        retiredRef.current = true;
        setBlocked(true);
        setError(t('settings.profilePage.saveUnconfirmed'));
        clear();
      };
      try {
        const result = await updateProfileImage(
          slot,
          assetId,
          expectedUserId,
          binding,
          presented.assetId,
        );
        if (!mounted.current) return;
        if (!result.ok || result.association?.assetId !== assetId) {
          retire();
          return;
        }
        const own = await verifyCurrentStepUpScope(expectedUserId, binding);
        if (!mounted.current) return;
        if (!own.ok) {
          retire();
          return;
        }
        setPresented(result.association);
        clear();
        setNotice(t('settings.profilePage.updated', { label }));
        onAttached?.();
      } catch {
        retire();
      } finally {
        actionLock.current = false;
        selectionLock.current = false;
      }
    });
  }, [item, slot, expectedUserId, binding, presented.assetId, label, clear, onAttached, t]);
  const remove = () => {
    if (
      actionLock.current ||
      selectionLock.current ||
      retiredRef.current ||
      retired ||
      busy ||
      !presented.assetId ||
      !mounted.current
    )
      return;
    actionLock.current = true;
    setError(null);
    setNotice(null);
    const retire = () => {
      if (!mounted.current) return;
      retiredRef.current = true;
      setBlocked(true);
      setError(t('settings.profilePage.saveUnconfirmed'));
    };
    startTransition(async () => {
      try {
        const result = await updateProfileImage(
          slot,
          null,
          expectedUserId,
          binding,
          presented.assetId,
        );
        if (!mounted.current) return;
        if (!result.ok || result.association?.assetId !== null) {
          if (result.code === 'PROFILE_MEDIA_REVIEW' || result.ok) retire();
          else setError(result.error ?? t('settings.profilePage.removeFailed', { label }));
          return;
        }
        const own = await verifyCurrentStepUpScope(expectedUserId, binding);
        if (!mounted.current) return;
        if (!own.ok) {
          retire();
          return;
        }
        setPresented(result.association);
        setNotice(t('settings.profilePage.removed', { label }));
      } catch {
        retire();
      } finally {
        actionLock.current = false;
      }
    });
  };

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
          <Avatar displayName={displayName} size="xl" image={presented.image} />
        )
      ) : (
        <div
          className="h-96 w-full overflow-hidden rounded-md bg-accent-subtle bg-cover bg-center"
          style={
            preview || coverUrl(presented.image)
              ? { backgroundImage: `url("${preview ?? coverUrl(presented.image)}")` }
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
          {!retired ? (
            <button
              type="button"
              className="nx-focusable rounded-sm text-accent-text hover:underline"
              onClick={() => upload.retry(item.localId)}
            >
              {t('settings.profilePage.retry')}
            </button>
          ) : null}
        </p>
      ) : null}
      <input
        ref={input}
        id={`${slot}-file`}
        type="file"
        accept={ACCEPTED_IMAGE_TYPES.join(',')}
        className="sr-only"
        aria-label={t('settings.profilePage.choose', { label })}
        disabled={retired || busy}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (
            !file ||
            selectionLock.current ||
            actionLock.current ||
            retiredRef.current ||
            retired ||
            busy
          )
            return;
          selectionLock.current = true;
          setChoosing(true);
          setError(null);
          setNotice(null);
          void (async () => {
            const retire = () => {
              if (mounted.current) {
                retiredRef.current = true;
                setBlocked(true);
                setError(t('settings.profilePage.saveUnconfirmed'));
              }
            };
            try {
              const own = await verifyCurrentStepUpScope(expectedUserId, binding);
              if (!mounted.current) return;
              if (!own.ok) {
                retire();
                return;
              }
              if (item) upload.remove(item.localId);
              attaching.current = null;
              const problems = upload.add([file]);
              if (problems.length > 0) {
                setError(problems.join(' '));
                selectionLock.current = false;
              }
            } catch {
              retire();
            } finally {
              if (mounted.current) setChoosing(false);
            }
          })();
        }}
      />
      <div className="flex flex-wrap gap-8">
        <button
          type="button"
          className="nx-btn-secondary"
          disabled={busy || retired}
          onClick={() => input.current?.click()}
        >
          {hasImage
            ? t('settings.profilePage.change', { label })
            : t('settings.profilePage.add', { label })}
        </button>
        {hasImage ? (
          <button
            type="button"
            className="nx-btn-ghost"
            disabled={busy || retired}
            onClick={remove}
          >
            {t('common.remove')}
          </button>
        ) : null}
      </div>
      {retired || notice ? (
        <button
          type="button"
          className="nx-btn-secondary"
          disabled={pending || choosing}
          onClick={() => window.location.reload()}
        >
          {t('settings.profilePage.reviewPhoto')}
        </button>
      ) : null}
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
  binding,
  avatarMediaId,
  coverMediaId,
}: {
  avatar: ImageLike | null | undefined;
  cover: ImageLike | null | undefined;
  displayName: string;
  expectedUserId: string;
  binding: string;
  avatarMediaId: string | null;
  coverMediaId: string | null;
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
        binding={binding}
        expectedMediaId={avatarMediaId}
      />
      <ProfileImageSlot
        slot="cover"
        current={cover}
        displayName={displayName}
        expectedUserId={expectedUserId}
        binding={binding}
        expectedMediaId={coverMediaId}
      />
      <p className="text-xs text-text-muted sm:col-span-2">
        {t('settings.profilePage.imagesHelp')}
      </p>
    </section>
  );
}
