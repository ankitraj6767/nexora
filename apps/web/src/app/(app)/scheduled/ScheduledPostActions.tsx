'use client';

import { useId, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { absoluteTime } from '@/lib/format';
import { useLocale } from '@/i18n/client';
import { deleteScheduledPost, publishScheduledNow, reschedulePost } from '@/app/_post/post-actions';

/**
 * Controls for one scheduled post: move it, publish it now, or delete it.
 *
 * Each is a real route — `PATCH /posts/{id}/schedule`, `POST /posts/{id}/publish-now`, `DELETE /posts/{id}/schedule` —
 * and none is optimistic: the list re-renders from the server after each. Delete asks first, because nothing
 * brings a deleted post back. The server's refusal (a time too soon, a lost creator role) is shown verbatim.
 */
export function ScheduledPostActions({
  postId,
  scheduledFor,
}: {
  postId: string;
  scheduledFor?: string;
}) {
  const { t, formatLocale } = useLocale();
  const router = useRouter();
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [draftWhen, setDraftWhen] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  // Date inputs are local, minute-resolution views of the current server instant. Keep only an
  // actual draft; treating the displayed minute as a change can silently truncate existing seconds.
  const currentWhen = editing && scheduledFor ? toLocalInput(new Date(scheduledFor)) : '';
  const when = draftWhen ?? currentWhen;
  if (editing && draftWhen !== null && draftWhen === currentWhen) setDraftWhen(null);
  const nextInstant = when !== '' && when !== currentWhen ? new Date(when).getTime() : NaN;
  const canSave = Number.isFinite(nextInstant);

  function closeReschedule() {
    setDraftWhen(null);
    setEditing(false);
  }

  function run(
    action: () => Promise<{ ok: boolean; error?: string }>,
    fallback: string,
    success?: string,
  ) {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await action();
      if (result.ok) {
        closeReschedule();
        setConfirmingDelete(false);
        if (success) {
          setNotice(success);
        }
        router.refresh();
      } else {
        setError(result.error ?? fallback);
      }
    });
  }

  return (
    <div className="mt-12 space-y-8 border-t border-border pt-12">
      <p className="text-xs text-text-muted">
        {scheduledFor ? (
          <time dateTime={scheduledFor}>
            {t('scheduled.publishesAt', { time: absoluteTime(scheduledFor, formatLocale) })}
          </time>
        ) : (
          t('scheduled.noTime')
        )}
      </p>

      {editing ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!canSave || isPending) return;
            // The browser's zone, which is the author's; the server receives an instant.
            run(
              () => reschedulePost(postId, new Date(nextInstant).toISOString()),
              t('scheduled.rescheduleFailed'),
              t('scheduled.rescheduled'),
            );
          }}
          className="flex flex-wrap items-end gap-8"
        >
          <div>
            <label htmlFor={`${id}-when`} className="nx-label">
              {t('composer.scheduleWhen')}
            </label>
            <input
              id={`${id}-when`}
              type="datetime-local"
              value={when}
              onChange={(event) => {
                const value = event.target.value;
                setDraftWhen(value === currentWhen ? null : value);
              }}
              disabled={isPending}
              className="nx-input w-auto"
              required
            />
          </div>
          <button
            type="submit"
            disabled={isPending || !canSave}
            className="nx-btn-primary px-12 text-xs"
          >
            {isPending ? t('common.saving') : t('common.save')}
          </button>
          <button
            type="button"
            onClick={closeReschedule}
            disabled={isPending}
            className="nx-btn-ghost px-12 text-xs"
          >
            {t('common.cancel')}
          </button>
        </form>
      ) : confirmingDelete ? (
        <div className="flex flex-wrap items-center gap-8">
          <p className="text-xs text-text">{t('scheduled.confirmDelete')}</p>
          <button
            type="button"
            onClick={() => run(() => deleteScheduledPost(postId), t('scheduled.deleteFailed'))}
            disabled={isPending}
            className="nx-btn-danger px-12 text-xs"
          >
            {t('scheduled.delete')}
          </button>
          <button
            type="button"
            onClick={() => setConfirmingDelete(false)}
            disabled={isPending}
            className="nx-btn-ghost px-12 text-xs"
          >
            {t('common.cancel')}
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-8">
          <button
            type="button"
            onClick={() => setEditing(true)}
            disabled={isPending}
            className="nx-btn-secondary px-12 text-xs"
          >
            {t('scheduled.reschedule')}
          </button>
          <button
            type="button"
            onClick={() =>
              run(
                () => publishScheduledNow(postId),
                t('scheduled.publishFailed'),
                t('scheduled.published'),
              )
            }
            disabled={isPending}
            className="nx-btn-primary px-12 text-xs"
          >
            {t('scheduled.publishNow')}
          </button>
          <button
            type="button"
            onClick={() => setConfirmingDelete(true)}
            disabled={isPending}
            className="nx-btn-ghost px-12 text-xs text-danger hover:text-danger"
          >
            {t('scheduled.delete')}
          </button>
        </div>
      )}

      {notice ? (
        <p aria-live="polite" className="text-xs text-text-muted">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function toLocalInput(date: Date): string {
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}
