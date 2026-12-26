'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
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
  expectedViewerId,
  ownerHandle,
  postId,
  caption,
  mediaId,
  altText,
}: {
  itemId: string;
  expectedViewerId: string;
  ownerHandle: string;
  postId: string;
  caption: string;
  mediaId: string;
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
  const [altReceipt, setAltReceipt] = useState<{ before: string; body: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [pending, setPending] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const lock = useRef(false);
  const terminalReview = useRef(false);
  const mounted = useRef(false);
  const retired = useRef(false);
  const ownerScope = JSON.stringify([expectedViewerId, itemId, postId, mediaId]);
  const initialScope = useRef(ownerScope);
  const activeViewer = useReactionViewer();
  if (activeViewer !== expectedViewerId || initialScope.current !== ownerScope)
    retired.current = true;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const ownerMatches = !retired.current && activeViewer === expectedViewerId;

  // Keep only exact confirmed values while older source props are still in flight.
  const currentCaption = captionReceipt?.before === caption ? captionReceipt.body : caption;
  const currentAlt = altReceipt?.before === altText ? altReceipt.body : altText;
  const draftCaption = captionDraft?.value ?? null;
  const draftAlt = altDraft?.mediaId === mediaId ? (altDraft.value ?? null) : null;
  if (captionReceipt && captionReceipt.before !== caption) setCaptionReceipt(null);
  if (altReceipt && altReceipt.before !== altText) setAltReceipt(null);
  if (!unconfirmed && !pending && captionDraft && matchesProjection(captionDraft, currentCaption))
    setCaptionDraft(null);
  if (!unconfirmed && !pending && altDraft && matchesProjection(altDraft, currentAlt))
    setAltDraft(null);

  const staleDraft =
    (captionDraft !== null &&
      captionDraft.base !== currentCaption &&
      !matchesProjection(captionDraft, currentCaption)) ||
    (altDraft !== null &&
      (altDraft.mediaId !== mediaId ||
        (altDraft.base !== currentAlt && !matchesProjection(altDraft, currentAlt))));
  const frozen = pending || unconfirmed || staleDraft || deleted;
  const captionChanged = draftCaption !== null && draftCaption.trim() !== currentCaption.trim();
  const altChanged = draftAlt !== null && draftAlt.trim() !== currentAlt.trim();
  const scope = { itemId, postId, expectedViewerId, mediaId };

  function start(operation: () => Promise<void>, unknownMessage: string) {
    if (
      !ownerMatches ||
      lock.current ||
      terminalReview.current ||
      unconfirmed ||
      staleDraft ||
      deleted
    )
      return;
    lock.current = true;
    setPending(true);
    setError(null);
    setNotice(null);
    void (async () => {
      try {
        await operation();
      } catch {
        if (mounted.current && !retired.current) {
          terminalReview.current = true;
          setUnconfirmed(true);
          setError(unknownMessage);
        }
      } finally {
        lock.current = false;
        if (mounted.current && !retired.current) setPending(false);
      }
    })();
  }
  const save = () => {
    if (frozen || (!captionChanged && !altChanged)) return;
    const attemptedCaption = captionChanged ? draftCaption : null;
    const attemptedAlt = altChanged ? draftAlt : null;
    start(async () => {
      const result = await editReel({
        ...scope,
        baseCaption: currentCaption,
        baseAltText: currentAlt,
        ...(attemptedCaption !== null ? { caption: attemptedCaption } : {}),
        ...(attemptedAlt !== null ? { altText: attemptedAlt } : {}),
      });
      if (!mounted.current || retired.current) return;
      const captionConfirmed =
        attemptedCaption !== null &&
        result.captionSaved === attemptedCaption.trim().replace(/\n{3,}/g, '\n\n');
      const altConfirmed = attemptedAlt !== null && result.altTextSaved === attemptedAlt.trim();
      if (captionConfirmed && result.captionSaved !== undefined) {
        setCaptionReceipt({ before: caption, body: result.captionSaved });
        setCaptionDraft((current) => (current === captionDraft ? null : current));
      }
      if (altConfirmed && result.altTextSaved !== undefined) {
        setAltReceipt({ before: altText, body: result.altTextSaved });
        setAltDraft((current) => (current === altDraft ? null : current));
      }
      if (
        result.ok &&
        (attemptedCaption === null || captionConfirmed) &&
        (attemptedAlt === null || altConfirmed)
      ) {
        setNotice(t('reels.saved'));
      } else {
        if (captionConfirmed) setNotice(t('reels.captionSaved'));
        if (result.ok || result.unconfirmed) {
          terminalReview.current = true;
          setUnconfirmed(true);
          setError(result.ok ? t('reels.editUnconfirmed') : result.error);
        } else {
          setError(result.error);
        }
      }
      if (captionConfirmed || altConfirmed) router.refresh();
    }, t('reels.editUnconfirmed'));
  };
  const remove = () => {
    if (frozen) return;
    start(async () => {
      const result = await deleteReel(scope);
      if (!mounted.current || retired.current) return;
      if (result.ok) {
        terminalReview.current = true;
        setDeleted(true);
        setNotice(t('reels.deletedConfirmed'));
        try {
          window.location.assign('/reels');
        } catch {
          /* Confirmed deletion remains true if navigation fails. */
        }
      } else {
        if (result.unconfirmed) {
          terminalReview.current = true;
          setUnconfirmed(true);
        } else setConfirmingDelete(false);
        setError(result.error ?? t('reels.deleteError'));
      }
    }, t('reels.deleteUnconfirmed'));
  };
  if (!ownerMatches) return null;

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
        {unconfirmed || staleDraft || deleted ? (
          <div className="flex flex-wrap gap-8">
            {!deleted ? (
              <a
                href={`/reels/${itemId}/edit`}
                target="_blank"
                rel="noreferrer"
                className="nx-focusable text-sm underline"
              >
                {t('reels.reviewEdit')}
              </a>
            ) : null}
            <a
              href={`/u/${encodeURIComponent(ownerHandle)}?tab=reels`}
              target="_blank"
              rel="noreferrer"
              className="nx-focusable text-sm underline"
            >
              {t('reels.reviewPublishedReels')}
            </a>
          </div>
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
            disabled={frozen}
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
              value={draftAlt ?? currentAlt}
              maxLength={1000}
              onChange={(event) =>
                setAltDraft({ mediaId, base: currentAlt, value: event.target.value })
              }
              disabled={frozen}
            />
          </div>
        ) : null}
        <button
          type="submit"
          className="nx-btn-primary w-full"
          disabled={frozen || (!captionChanged && !altChanged)}
        >
          <span aria-live="polite">{pending ? t('common.saving') : t('reels.saveChanges')}</span>
        </button>
      </form>

      <div className="nx-card space-y-8 p-16">
        <h2 className="text-base font-semibold">{t('reels.deleteHeading')}</h2>
        <p className="text-sm text-text-muted">{t('reels.deleteBody')}</p>
        {confirmingDelete ? (
          <div className="flex gap-8">
            <button type="button" className="nx-btn-danger" onClick={remove} disabled={frozen}>
              {t('reels.deleteConfirm')}
            </button>
            <button
              type="button"
              className="nx-btn-ghost"
              onClick={() => setConfirmingDelete(false)}
              disabled={frozen}
            >
              {t('common.cancel')}
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="nx-btn-secondary"
            onClick={() => setConfirmingDelete(true)}
            disabled={frozen}
          >
            {t('reels.delete')}
          </button>
        )}
      </div>
    </div>
  );
}
