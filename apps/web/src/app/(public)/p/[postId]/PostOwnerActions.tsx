'use client';

import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { unstable_rethrow, useRouter } from 'next/navigation';
import type { FeelingOption, PostView } from '@/lib/types';
import { feelingLabelKey } from '@/lib/feelings';
import { useT } from '@/i18n/client';
import { Dialog } from '@/app/_ui/Dialog';
import { editPost, setPostArchived } from '@/app/_post/post-actions';
import { deletePost } from './comment-actions';
import { usePostEditProjection } from './PostEditProjection';

/**
 * Edit and delete, for the post's own author.
 *
 * <h2>Delete: two steps, and not optimistic</h2>
 * Brief §81 forbids optimistic updates for anything consequential, and §44 asks for a confirmation on
 * destructive actions. Deleting a post is irreversible — there is no undo endpoint and no trash — so the
 * button asks first and only navigates once the server has agreed.
 *
 * <h2>Edit: a dialog, and only the fields that changed</h2>
 * `PATCH /posts/{postId}` takes the body, a location name and a feeling, each optional, and refuses a request
 * that changes nothing. The dialog sends only what the author touched, clearing a location or feeling with the
 * server's explicit `clear…` flags rather than an empty string. Mentions and hashtags are re-extracted by the
 * server from the new text, so nothing here tries to preserve spans.
 *
 * The edit window (24 hours by default) is the server's to enforce: past it the server answers `GONE` with its
 * own message, which the dialog shows as-is. Readers see "edited" on the post and in the feed afterwards.
 */
export function PostOwnerActions({
  postId,
  body,
  locationName,
  feeling,
  feelings,
  editable = true,
  archived = false,
  removedByCommunity = false,
}: {
  postId: string;
  body: string;
  locationName?: string;
  feeling?: string;
  /** `GET /meta/feelings`, for the picker. Empty when unavailable — the picker is then omitted. */
  feelings: FeelingOption[];
  /** False for a plain repost, which has no words of its own. */
  editable?: boolean;
  /** `PostView.archivedAt` is set: hidden from everybody but the author. */
  archived?: boolean;
  /**
   * `PostView.communityRemoval` is set (V1078): the community's moderators removed it. It is archived and the server
   * refuses an unarchive, so the archive toggle is not offered.
   */
  removedByCommunity?: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const projection = usePostEditProjection();
  const [confirming, setConfirming] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editSession, setEditSession] = useState(0);
  const latestEditSession = useRef(0);
  const [refreshReceipt, setRefreshReceipt] = useState<{ postId: string; session: number } | null>(
    null,
  );
  const refreshedReceipt = useRef<typeof refreshReceipt>(null);
  useEffect(() => {
    if (
      !refreshReceipt ||
      editing ||
      refreshReceipt.postId !== postId ||
      refreshReceipt.session !== latestEditSession.current ||
      refreshedReceipt.current === refreshReceipt
    )
      return;
    refreshedReceipt.current = refreshReceipt;
    // The confirmed overlay and closed dialog have committed. Keep the subsequent independent
    // App Router read out of the edit dialog's async server-action transition.
    router.refresh();
  }, [refreshReceipt, editing, postId, router]);
  const [confirmedRead, setConfirmedRead] = useState<{ postId: string; session: number } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  /** Not optimistic: the label flips once the server has agreed, and the page re-renders from it. */
  function toggleArchive() {
    setConfirmedRead(null);
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await setPostArchived(postId, !archived);
      if (result.ok) {
        setNotice(archived ? t('post.unarchived') : t('post.archived'));
        router.refresh();
      } else {
        setError(result.error ?? t('post.errors.archiveFailed'));
      }
    });
  }

  function remove() {
    setError(null);
    startTransition(async () => {
      const result = await deletePost(postId);
      if (result.ok) {
        // Confirmed by the server before leaving. The post is gone, so this route now 404s.
        router.push('/feed');
      } else {
        setError(result.error ?? t('post.errors.deleteFailed'));
        setConfirming(false);
      }
    });
  }

  if (confirming) {
    return (
      <div className="flex flex-col items-end gap-4">
        <p aria-live="polite" className="text-xs text-text">
          {t('post.deleteConfirm')}
        </p>
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => setConfirming(false)}
            disabled={isPending}
            className="nx-btn-secondary px-12 text-xs"
          >
            {t('post.deleteKeep')}
          </button>
          <button
            type="button"
            onClick={remove}
            disabled={isPending}
            className="nx-btn-danger px-12 text-xs"
          >
            <span aria-live="polite">{isPending ? t('post.deleting') : t('post.delete')}</span>
          </button>
        </div>
        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col items-end gap-4">
      <div className="flex items-center gap-4">
        {editable ? (
          <button
            type="button"
            onClick={() => {
              setConfirmedRead(null);
              // Start the next draft from the current post; a refresh can update it while closed.
              latestEditSession.current += 1;
              setEditSession(latestEditSession.current);
              setEditing(true);
            }}
            className="nx-btn-ghost px-12 text-xs"
          >
            {t('editPost.open')}
          </button>
        ) : null}
        {removedByCommunity ? null : (
          <button
            type="button"
            onClick={toggleArchive}
            disabled={isPending}
            className="nx-btn-ghost px-12 text-xs"
            aria-describedby={`${postId}-archive-help`}
          >
            {archived ? t('post.unarchive') : t('post.archive')}
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            setConfirmedRead(null);
            setConfirming(true);
          }}
          className="nx-btn-ghost px-12 text-xs text-danger hover:text-danger"
        >
          {t('post.delete')}
        </button>
      </div>
      <p id={`${postId}-archive-help`} className="sr-only">
        {archived ? t('post.unarchiveHelp') : t('post.archiveHelp')}
      </p>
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
      {editable &&
      projection &&
      !archived &&
      !removedByCommunity &&
      !editing &&
      confirmedRead?.postId === postId &&
      confirmedRead.session === editSession ? (
        <details className="max-w-64 space-y-4 text-xs">
          <summary className="nx-focusable cursor-pointer rounded-sm text-text-muted">
            {t('editPost.currentReadOptions')}
          </summary>
          <p className="text-text-muted">{t('editPost.currentReadHint')}</p>
          <a
            href={`/p/${encodeURIComponent(postId)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="nx-focusable rounded-sm underline"
          >
            {t('editPost.currentReadNewTab')}
          </a>
        </details>
      ) : null}
      {editable ? (
        <EditPostDialog
          key={editSession}
          open={editing}
          onClose={() => setEditing(false)}
          postId={postId}
          body={projection?.receipt ? (projection.receipt.body ?? '') : body}
          locationName={projection?.receipt ? projection.receipt.locationName : locationName}
          feeling={projection?.receipt ? projection.receipt.feeling : feeling}
          feelings={feelings}
          onSaved={(post) => {
            if (
              projection &&
              editSession === latestEditSession.current &&
              post?.id === postId &&
              post.isOwn === true &&
              typeof post.editedAt === 'string' &&
              post.editedAt === post.editedAt.trim() &&
              /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(post.editedAt) &&
              Number.isFinite(Date.parse(post.editedAt))
            ) {
              setConfirmedRead({ postId, session: editSession });
            }
            projection?.accept(post);
            setEditing(false);
            setRefreshReceipt({ postId, session: editSession });
          }}
        />
      ) : null}
    </div>
  );
}

function EditPostDialog({
  open,
  onClose,
  postId,
  body,
  locationName,
  feeling,
  feelings,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  postId: string;
  body: string;
  locationName?: string;
  feeling?: string;
  feelings: FeelingOption[];
  onSaved: (post: PostView | undefined) => void;
}) {
  const t = useT();
  const id = useId();
  const [text, setText] = useState(body);
  const [place, setPlace] = useState(locationName ?? '');
  const [mood, setMood] = useState(feeling ?? '');
  const [error, setError] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const writeState = useRef<'idle' | 'pending' | 'unconfirmed'>('idle');
  const [isPending, startTransition] = useTransition();

  const length = Array.from(text).length;
  const over = length > 5000;
  const bodyChanged = text.trim() !== body.trim();
  const placeChanged = place.trim() !== (locationName ?? '').trim();
  const moodChanged = mood !== (feeling ?? '');
  const changed = bodyChanged || placeChanged || moodChanged;

  function close() {
    // Reopening starts from the post as it stands, not from an abandoned draft.
    setText(body);
    setPlace(locationName ?? '');
    setMood(feeling ?? '');
    setError(null);
    onClose();
  }

  function save() {
    if (!changed || over || isPending || writeState.current !== 'idle') {
      return;
    }
    writeState.current = 'pending';
    setError(null);
    startTransition(async () => {
      let result: Awaited<ReturnType<typeof editPost>>;
      try {
        result = await editPost(postId, {
          ...(bodyChanged ? { body: text } : {}),
          ...(placeChanged
            ? place.trim() === ''
              ? { clearLocation: true }
              : { location: { name: place } }
            : {}),
          ...(moodChanged ? (mood === '' ? { clearFeeling: true } : { feeling: mood }) : {}),
        });
      } catch (error) {
        unstable_rethrow(error);
        // The write may have reached the server even if the action response did not.
        writeState.current = 'unconfirmed';
        setUnconfirmed(true);
        return;
      } finally {
        if (writeState.current === 'pending') writeState.current = 'idle';
      }
      if (result.ok) {
        onSaved(result.post);
      } else {
        // The text stays. A refusal — the window has passed, a rate limit — must not cost the edit.
        setError(result.error ?? t('editPost.failed'));
      }
    });
  }

  // A feeling the post already carries stays selectable even if this build has no label for it.
  const currentUnknown = feeling && !feelings.some((option) => option.key === feeling);

  return (
    <Dialog open={open} onClose={close} title={t('editPost.title')} size="lg">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
        className="space-y-12"
      >
        <div>
          <label htmlFor={`${id}-body`} className="nx-label">
            {t('editPost.body')}
          </label>
          <textarea
            id={`${id}-body`}
            value={text}
            onChange={(event) => setText(event.target.value)}
            rows={5}
            className="nx-input resize-y"
            aria-describedby={`${id}-hint`}
          />
          {length >= 4000 ? (
            <p
              aria-live="polite"
              className={`mt-4 text-xs ${over ? 'text-danger' : 'text-text-muted'}`}
            >
              {5000 - length}
            </p>
          ) : null}
        </div>

        <div>
          <label htmlFor={`${id}-place`} className="nx-label">
            {t('composer.location')}
          </label>
          <input
            id={`${id}-place`}
            type="text"
            value={place}
            onChange={(event) => setPlace(event.target.value)}
            maxLength={160}
            placeholder={t('composer.locationPlaceholder')}
            className="nx-input"
          />
        </div>

        {feelings.length > 0 || feeling ? (
          <div>
            <label htmlFor={`${id}-feeling`} className="nx-label">
              {t('composer.feeling')}
            </label>
            <select
              id={`${id}-feeling`}
              value={mood}
              onChange={(event) => setMood(event.target.value)}
              className="nx-input"
            >
              <option value="">{t('composer.noFeeling')}</option>
              {currentUnknown ? <option value={feeling}>{feeling}</option> : null}
              {feelings.map((option) => {
                const label = feelingLabelKey(option.key);
                return (
                  <option key={option.key} value={option.key}>
                    {option.emoji} {label ? t(label) : option.key}
                  </option>
                );
              })}
            </select>
          </div>
        ) : null}

        <p id={`${id}-hint`} className="text-xs text-text-muted">
          {t('editPost.hint')}
        </p>

        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}

        {unconfirmed ? (
          <div className="space-y-4">
            <p role="alert" className="text-sm text-text">
              {t('editPost.unconfirmed')}
            </p>
            <a
              href={`/p/${encodeURIComponent(postId)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="nx-focusable rounded-sm text-sm underline"
            >
              {t('editPost.checkNewTab')}
            </a>
          </div>
        ) : null}

        <div className="flex items-center justify-end gap-8">
          <button type="button" onClick={close} disabled={isPending} className="nx-btn-ghost px-12">
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            disabled={!changed || over || isPending || unconfirmed}
            className="nx-btn-primary px-20"
          >
            <span aria-live="polite">{isPending ? t('common.saving') : t('common.save')}</span>
          </button>
        </div>
      </form>
    </Dialog>
  );
}
