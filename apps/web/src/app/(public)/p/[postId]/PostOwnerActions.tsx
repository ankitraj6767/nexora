'use client';

import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { FeelingOption, PostView } from '@/lib/types';
import { feelingLabelKey } from '@/lib/feelings';
import { useT } from '@/i18n/client';
import { Dialog } from '@/app/_ui/Dialog';
import { editPost, setPostArchived } from '@/app/_post/post-actions';
import { deletePost } from './comment-actions';
import { usePostEditProjection } from './PostEditProjection';
import { useReactionViewer } from '@/app/_post/reactions';
import { confirmedPostEditReceipt, type PostEditScope } from '@/lib/post-edit-receipt';
import { confirmedArchiveReceipt } from '@/lib/post-lifecycle-receipt';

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
  viewerId,
  authorPageId,
  postState,
  editedAt,
  body,
  locationName,
  feeling,
  feelings,
  editable = true,
  archived = false,
  removedByCommunity = false,
}: {
  postId: string;
  viewerId: string;
  authorPageId?: string;
  postState?: PostView['state'];
  editedAt?: string;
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
  const activeViewer = useReactionViewer();
  const retiredOwner = useRef(false);
  if (activeViewer !== viewerId) retiredOwner.current = true;
  const ownerMatches = activeViewer === viewerId && !retiredOwner.current;
  const [blockedEdit, setBlockedEdit] = useState(false);
  const verifiedEditable = editable && !!postState && ownerMatches;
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
      !ownerMatches ||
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
  }, [refreshReceipt, editing, postId, router, ownerMatches]);
  const [confirmedRead, setConfirmedRead] = useState<{ postId: string; session: number } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const lifecycleLock = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, [postId, viewerId]);
  const [lifecycleUnknown, setLifecycleUnknown] = useState(false);
  const [lifecycleConfirmed, setLifecycleConfirmed] = useState(false);
  const lifecycleFrozen = isPending || lifecycleUnknown || lifecycleConfirmed || !ownerMatches;

  function unknownLifecycle() {
    if (!mounted.current || retiredOwner.current) return;
    setLifecycleUnknown(true);
    setError(t('post.lifecycleUnconfirmed'));
  }

  /** Archive and restore require the exact current authored-state receipt. */
  function toggleArchive() {
    if (lifecycleFrozen || lifecycleLock.current) return;
    lifecycleLock.current = true;
    setConfirmedRead(null);
    setError(null);
    setNotice(null);
    startTransition(async () => {
      let result: Awaited<ReturnType<typeof setPostArchived>>;
      try {
        result = await setPostArchived(postId, !archived, viewerId, authorPageId);
      } catch {
        unknownLifecycle();
        return;
      }
      if (!mounted.current || retiredOwner.current) return;
      if (
        result.ok &&
        confirmedArchiveReceipt(result.post, postId, viewerId, !archived, authorPageId)
      ) {
        setLifecycleConfirmed(true);
        setNotice(archived ? t('post.unarchived') : t('post.archived'));
        window.location.reload();
        return;
      }
      if (
        result.ok ||
        result.code === 'POST_LIFECYCLE_UNCONFIRMED' ||
        result.code === 'POST_LIFECYCLE_SCOPE_CHANGED'
      ) {
        unknownLifecycle();
        return;
      }
      lifecycleLock.current = false;
      setError(result.error ?? t('post.errors.archiveFailed'));
    });
  }

  function remove() {
    if (lifecycleFrozen || lifecycleLock.current) return;
    lifecycleLock.current = true;
    setError(null);
    startTransition(async () => {
      let result: Awaited<ReturnType<typeof deletePost>>;
      try {
        result = await deletePost(postId, viewerId);
      } catch {
        unknownLifecycle();
        return;
      }
      if (!mounted.current || retiredOwner.current) return;
      if (result.ok) {
        setLifecycleConfirmed(true);
        // Only the exact 204 action receipt can leave the post. A lost response stays for review.
        window.location.assign('/feed');
        return;
      }
      if (
        result.code === 'POST_LIFECYCLE_UNCONFIRMED' ||
        result.code === 'POST_LIFECYCLE_SCOPE_CHANGED'
      ) {
        unknownLifecycle();
        return;
      }
      lifecycleLock.current = false;
      setError(result.error ?? t('post.errors.deleteFailed'));
      setConfirming(false);
    });
  }

  if (!ownerMatches) return null;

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
            disabled={isPending || lifecycleConfirmed}
            className="nx-btn-secondary px-12 text-xs"
          >
            {lifecycleUnknown ? t('common.cancel') : t('post.deleteKeep')}
          </button>
          <button
            type="button"
            onClick={remove}
            disabled={lifecycleFrozen}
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
        {lifecycleUnknown ? (
          <button
            type="button"
            className="nx-focusable underline text-xs"
            onClick={() => window.location.reload()}
          >
            {t('post.reviewPost')}
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col items-end gap-4">
      <div className="flex items-center gap-4">
        {verifiedEditable ? (
          <button
            type="button"
            disabled={blockedEdit || lifecycleFrozen}
            onClick={() => {
              if (blockedEdit || lifecycleFrozen || retiredOwner.current) return;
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
            disabled={lifecycleFrozen}
            className="nx-btn-ghost px-12 text-xs"
            aria-describedby={`${postId}-archive-help`}
          >
            {archived ? t('post.unarchive') : t('post.archive')}
          </button>
        )}
        <button
          type="button"
          disabled={lifecycleFrozen}
          onClick={() => {
            if (lifecycleFrozen) return;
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
      {lifecycleUnknown ? (
        <button
          type="button"
          className="nx-focusable underline text-xs"
          onClick={() => window.location.reload()}
        >
          {t('post.reviewPost')}
        </button>
      ) : null}
      {blockedEdit && !editing ? (
        <div role="alert" className="space-y-4 text-xs text-danger">
          <p>{t('editPost.reviewBeforeEditing')}</p>
          <a
            href={`/p/${encodeURIComponent(postId)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="nx-focusable underline"
          >
            {t('editPost.checkNewTab')}
          </a>
        </div>
      ) : null}
      {verifiedEditable &&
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
      {verifiedEditable && postState ? (
        <EditPostDialog
          key={editSession}
          open={editing}
          onClose={() => setEditing(false)}
          postId={postId}
          viewerId={viewerId}
          authorPageId={authorPageId}
          postState={postState}
          previousEditedAt={projection?.receipt?.editedAt ?? editedAt ?? undefined}
          onUnconfirmed={() => setBlockedEdit(true)}
          body={projection?.receipt ? (projection.receipt.body ?? '') : body}
          locationName={projection?.receipt ? projection.receipt.locationName : locationName}
          feeling={projection?.receipt ? projection.receipt.feeling : feeling}
          feelings={feelings}
          onSaved={(post) => {
            const scope: PostEditScope = {
              postId,
              viewerId,
              authorPageId,
              state: postState,
              previousEditedAt: projection?.receipt?.editedAt ?? editedAt,
            };
            if (
              retiredOwner.current ||
              editSession !== latestEditSession.current ||
              !confirmedPostEditReceipt(post, scope, {})
            )
              return false;
            if (projection && post.editedAt) setConfirmedRead({ postId, session: editSession });
            projection?.accept(post);
            setEditing(false);
            setRefreshReceipt({ postId, session: editSession });
            return true;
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
  viewerId,
  authorPageId,
  postState,
  previousEditedAt,
  onUnconfirmed,
  body,
  locationName,
  feeling,
  feelings,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  postId: string;
  viewerId: string;
  authorPageId?: string;
  postState: PostEditScope['state'];
  previousEditedAt?: string;
  onUnconfirmed: () => void;
  body: string;
  locationName?: string;
  feeling?: string;
  feelings: FeelingOption[];
  onSaved: (post: PostView | undefined) => boolean;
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
  const activeViewer = useReactionViewer();
  const liveOwner = useRef(activeViewer);
  liveOwner.current = activeViewer;
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, [postId, viewerId]);

  const length = Array.from(text).length;
  const over = length > 5000;
  const bodyChanged = text.trim() !== body.trim();
  const placeChanged = place.trim() !== (locationName ?? '').trim();
  const moodChanged = mood !== (feeling ?? '');
  const changed = bodyChanged || placeChanged || moodChanged;

  function close() {
    if (writeState.current === 'pending' || isPending) return;
    // Reopening starts from the post as it stands, not from an abandoned draft.
    setText(body);
    setPlace(locationName ?? '');
    setMood(feeling ?? '');
    setError(null);
    onClose();
  }

  function save() {
    if (
      !changed ||
      over ||
      isPending ||
      liveOwner.current !== viewerId ||
      writeState.current !== 'idle'
    ) {
      return;
    }
    writeState.current = 'pending';
    setError(null);
    startTransition(async () => {
      const stillCurrent = () => mounted.current && liveOwner.current === viewerId;
      const uncertain = () => {
        if (!stillCurrent()) return;
        writeState.current = 'unconfirmed';
        setUnconfirmed(true);
        onUnconfirmed();
      };
      try {
        const result = await editPost(
          postId,
          {
            ...(bodyChanged ? { body: text } : {}),
            ...(placeChanged
              ? place.trim() === ''
                ? { clearLocation: true }
                : { location: { name: place } }
              : {}),
            ...(moodChanged ? (mood === '' ? { clearFeeling: true } : { feeling: mood }) : {}),
          },
          viewerId,
          postState,
          previousEditedAt,
          authorPageId,
        );
        if (!stillCurrent()) return;
        if (result.ok) {
          if (!onSaved(result.post)) uncertain();
          return;
        }
        if (result.code === 'POST_EDIT_UNCONFIRMED' || result.code === 'POST_EDIT_SCOPE_CHANGED') {
          uncertain();
          return;
        }
        writeState.current = 'idle';
        setError(result.error ?? t('editPost.failed'));
      } catch {
        uncertain();
      } finally {
        if (writeState.current === 'pending') writeState.current = 'idle';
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
        method="post"
      >
        <fieldset
          disabled={isPending || unconfirmed || activeViewer !== viewerId}
          className="space-y-12 min-w-0"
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
        </fieldset>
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
            disabled={!changed || over || isPending || unconfirmed || activeViewer !== viewerId}
            className="nx-btn-primary px-20"
          >
            <span aria-live="polite">{isPending ? t('common.saving') : t('common.save')}</span>
          </button>
        </div>
      </form>
    </Dialog>
  );
}
