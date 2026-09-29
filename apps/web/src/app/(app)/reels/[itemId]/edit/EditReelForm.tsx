'use client';

import { useId, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { deleteReel, editReel } from '../../../shortvideo-actions';

/**
 * The caption and alt-text form for one's own reel, plus delete.
 *
 * Only changed fields are sent, so saving an untouched alt text does not rewrite it and an unchanged caption does
 * not mark the post edited. Delete is confirmed inline (a second button) rather than through `window.confirm`,
 * which some assistive technologies announce poorly; it is not optimistic, because it cannot be undone.
 */
export function EditReelForm({
  itemId,
  postId,
  caption,
  mediaId,
  altText,
}: {
  itemId: string;
  postId: string;
  caption: string;
  mediaId?: string;
  altText: string;
}) {
  const t = useT();
  const router = useRouter();
  const captionId = useId();
  const altId = useId();
  const [draftCaption, setDraftCaption] = useState(caption);
  const [draftAlt, setDraftAlt] = useState(altText);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [pending, startTransition] = useTransition();

  const captionChanged = draftCaption.trim() !== caption.trim();
  const altChanged = mediaId !== undefined && draftAlt.trim() !== altText.trim();

  const save = () => {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await editReel({
        itemId,
        postId,
        ...(captionChanged ? { caption: draftCaption } : {}),
        ...(altChanged && mediaId ? { mediaId, altText: draftAlt } : {}),
      });
      if (result.ok) {
        setNotice(t('reels.saved'));
        router.refresh();
      } else {
        setError(result.error ?? t('reels.editError'));
      }
    });
  };

  const remove = () => {
    setError(null);
    startTransition(async () => {
      const result = await deleteReel(itemId);
      if (result.ok) {
        router.push('/reels');
      } else {
        setConfirmingDelete(false);
        setError(result.error ?? t('reels.deleteError'));
      }
    });
  };

  return (
    <div className="space-y-16">
      <form
        className="nx-card space-y-16 p-16"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        {error ? (
          <p
            role="alert"
            className="rounded-md border border-danger bg-danger-subtle px-12 py-8 text-sm"
          >
            {error}
          </p>
        ) : null}
        {notice ? (
          <p role="status" className="rounded-md bg-surface-sunken px-12 py-8 text-sm text-text">
            {notice}
          </p>
        ) : null}
        <div>
          <label htmlFor={captionId} className="nx-label">
            {t('reels.caption')}
          </label>
          <textarea
            id={captionId}
            className="nx-input min-h-[120px]"
            value={draftCaption}
            maxLength={2000}
            onChange={(event) => setDraftCaption(event.target.value)}
            disabled={pending}
            aria-describedby={`${captionId}-help`}
          />
          <p id={`${captionId}-help`} className="mt-4 text-xs text-text-muted">
            {t('reels.captionHelp')}
          </p>
        </div>
        {mediaId ? (
          <div>
            <label htmlFor={altId} className="nx-label">
              {t('reels.altText')}
            </label>
            <input
              id={altId}
              className="nx-input"
              value={draftAlt}
              maxLength={1000}
              onChange={(event) => setDraftAlt(event.target.value)}
              disabled={pending}
            />
          </div>
        ) : null}
        <button
          type="submit"
          className="nx-btn-primary w-full"
          disabled={pending || (!captionChanged && !altChanged)}
        >
          <span aria-live="polite">{pending ? t('common.saving') : t('reels.saveChanges')}</span>
        </button>
      </form>

      <div className="nx-card space-y-8 p-16">
        <h2 className="text-base font-semibold">{t('reels.deleteHeading')}</h2>
        <p className="text-sm text-text-muted">{t('reels.deleteBody')}</p>
        {confirmingDelete ? (
          <div className="flex gap-8">
            <button type="button" className="nx-btn-danger" onClick={remove} disabled={pending}>
              {t('reels.deleteConfirm')}
            </button>
            <button
              type="button"
              className="nx-btn-ghost"
              onClick={() => setConfirmingDelete(false)}
              disabled={pending}
            >
              {t('common.cancel')}
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="nx-btn-secondary"
            onClick={() => setConfirmingDelete(true)}
            disabled={pending}
          >
            {t('reels.delete')}
          </button>
        )}
      </div>
    </div>
  );
}
