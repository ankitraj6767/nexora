'use client';

import { useId, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { deleteReel, editReel } from '../../../shortvideo-actions';

type Draft = { base: string; value: string };

function matchesProjection(draft: Draft, current: string): boolean {
  // Treat server-normalized echoes as settled only when the source actually moved. While typing,
  // a trailing space can be the beginning of the next word and must not be stripped by a render.
  return (
    draft.value === current || (draft.base !== current && draft.value.trim() === current.trim())
  );
}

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
  const [captionDraft, setCaptionDraft] = useState<Draft | null>(null);
  const [altDraft, setAltDraft] = useState<(Draft & { mediaId: string }) | null>(null);
  const [captionReceipt, setCaptionReceipt] = useState<{ before: string; body: string } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [pending, startTransition] = useTransition();

  // After a partial save, the acknowledged caption is older than any changed server prop.
  const currentCaption = captionReceipt?.before === caption ? captionReceipt.body : caption;
  const draftCaption = captionDraft?.value ?? null;
  const draftAlt = altDraft?.mediaId === mediaId ? (altDraft?.value ?? null) : null;
  if (captionReceipt && captionReceipt.before !== caption) setCaptionReceipt(null);
  if (captionDraft && matchesProjection(captionDraft, currentCaption)) setCaptionDraft(null);
  if (altDraft && (altDraft.mediaId !== mediaId || matchesProjection(altDraft, altText))) {
    setAltDraft(null);
  }

  const captionChanged = draftCaption !== null && draftCaption.trim() !== currentCaption.trim();
  const altChanged =
    mediaId !== undefined && draftAlt !== null && draftAlt.trim() !== altText.trim();

  const save = () => {
    if (pending || (!captionChanged && !altChanged)) return;
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await editReel({
        itemId,
        postId,
        ...(captionChanged && draftCaption !== null ? { caption: draftCaption } : {}),
        ...(altChanged && mediaId && draftAlt !== null ? { mediaId, altText: draftAlt } : {}),
      });
      if (result.ok) {
        setNotice(t('reels.saved'));
        router.refresh();
      } else {
        if (result.captionSaved !== undefined) {
          setCaptionReceipt({ before: caption, body: result.captionSaved });
          setCaptionDraft((current) => (current === captionDraft ? null : current));
          setNotice(t('reels.captionSaved'));
          router.refresh();
        }
        setError(result.error);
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
            value={draftCaption ?? currentCaption}
            maxLength={2000}
            onChange={(event) =>
              setCaptionDraft({ base: currentCaption, value: event.target.value })
            }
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
              value={draftAlt ?? altText}
              maxLength={1000}
              onChange={(event) =>
                setAltDraft({ mediaId, base: altText, value: event.target.value })
              }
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
