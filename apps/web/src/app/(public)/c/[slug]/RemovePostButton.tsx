'use client';

import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import type { CommunityRemovalReason } from '@/lib/types';
import { removeCommunityPost } from './remove-actions';

/** `posts.api.CommunityRemovalReason`, in the order a moderator reaches for them. */
const REASONS: readonly CommunityRemovalReason[] = [
  'BREAKS_RULES',
  'OFF_TOPIC',
  'SPAM',
  'HARASSMENT',
  'OTHER',
];

/** `CommunityPostRemovalService.NOTE_MAX`. */
const NOTE_MAX = 400;

/**
 * "Remove" for a community moderator, with the reason dialog (V1078). Rendered on published posts for owners and
 * moderators only; the server refuses anybody else, and a moderator who does not outrank the author gets the
 * server's own message.
 *
 * <h2>Native `<dialog>`</h2>
 * Same reasoning as `ReportDialog`: `showModal()` brings focus trapping, Escape and an inert background.
 *
 * <h2>The reason is shown to the author; the note is not</h2>
 * Both fields say so, because the two audiences are different and a moderator typing for colleagues must not be
 * surprised to find the author reading it. No reason is preselected: a removal is attributed to the community in
 * front of the author, and an accidental submit should not pick "Harassment" for them.
 *
 * Not optimistic: the list is re-read after the server agreed (`router.refresh()`).
 */
export function RemovePostButton({
  communityId,
  slug,
  postId,
}: {
  communityId: string;
  slug: string;
  postId: string;
}) {
  const t = useT();
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<CommunityRemovalReason | ''>('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const formId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const noteLength = Array.from(note.trim()).length;
  const noteOver = noteLength > NOTE_MAX;

  function submit() {
    if (reason === '') {
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await removeCommunityPost(communityId, slug, postId, reason, note);
      if (!result.ok) {
        setError(result.error ?? t('communities.page.removeFailed'));
        return;
      }
      setOpen(false);
      router.refresh();
    });
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
        aria-label={t('communities.page.removeLabel')}
        className="nx-btn-ghost px-8 text-2xs text-danger"
      >
        {t('communities.page.remove')}
      </button>

      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions --
          Backdrop click is a mouse-only convenience on top of the keyboard dismissal showModal() already provides
          (Escape, focus trap). Same false positive ReportDialog documents. */}
      <dialog
        ref={dialogRef}
        onClose={() => setOpen(false)}
        onClick={(event) => {
          if (event.target === dialogRef.current && !pending) {
            setOpen(false);
          }
        }}
        aria-labelledby={`${formId}-title`}
        aria-describedby={`${formId}-lead`}
        className="nx-card m-auto w-[min(32rem,calc(100vw-2rem))] p-0 shadow-xl backdrop:bg-overlay"
      >
        <div className="p-24">
          <h2 id={`${formId}-title`} className="text-lg">
            {t('communities.page.removeTitle')}
          </h2>
          <p id={`${formId}-lead`} className="mt-4 text-sm text-text-muted">
            {t('communities.page.removeLead')}
          </p>

          <div className="mt-16">
            <label htmlFor={`${formId}-reason`} className="nx-label">
              {t('communities.page.removeReason')}
            </label>
            <select
              id={`${formId}-reason`}
              value={reason}
              onChange={(event) => setReason(event.target.value as CommunityRemovalReason | '')}
              aria-describedby={`${formId}-reason-help`}
              className="nx-input"
              required
            >
              <option value="">{t('communities.page.removeChooseReason')}</option>
              {REASONS.map((option) => (
                <option key={option} value={option}>
                  {t(`communities.page.removeReasons.${option}`)}
                </option>
              ))}
            </select>
            <p id={`${formId}-reason-help`} className="mt-4 text-xs text-text-muted">
              {t('communities.page.removeReasonHelp')}
            </p>
          </div>

          <div className="mt-16">
            <label htmlFor={`${formId}-note`} className="nx-label">
              {t('communities.page.removeNote')}
            </label>
            <textarea
              id={`${formId}-note`}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              rows={3}
              aria-describedby={`${formId}-note-help`}
              className="nx-input resize-y"
            />
            <p id={`${formId}-note-help`} className="mt-4 text-xs text-text-muted">
              {t('communities.page.removeNoteHelp')}
            </p>
            {noteLength > NOTE_MAX * 0.8 ? (
              <p
                aria-live="polite"
                className={`mt-4 text-xs ${noteOver ? 'text-danger' : 'text-text-muted'}`}
              >
                {NOTE_MAX - noteLength}
              </p>
            ) : null}
          </div>

          {error ? (
            <p role="alert" className="mt-16 text-sm text-danger">
              {error}
            </p>
          ) : null}

          <div className="mt-24 flex justify-end gap-8">
            <button
              type="button"
              onClick={() => setOpen(false)}
              disabled={pending}
              className="nx-btn-secondary"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              onClick={submit}
              disabled={pending || reason === '' || noteOver}
              className="nx-btn-danger"
            >
              <span aria-live="polite">
                {pending ? t('communities.page.removing') : t('communities.page.removeSubmit')}
              </span>
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
}
