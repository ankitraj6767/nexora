'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { CommentView } from '@/lib/types';
import { useT } from '@/i18n/client';
import {
  canEditOwnComment,
  canonicalCommentBody,
  confirmedCommentEdit,
  type CommentEditScope,
} from '@/lib/comment-receipt';
import { editComment } from './comment-actions';
import { useCommentRowOperation } from './useCommentRowOperation';

export type RecoveredCommentDraft = { text: string; attachment?: boolean };
export function useRetiredCommentDraft(
  draft: RecoveredCommentDraft,
  recover?: (draft: RecoveredCommentDraft) => void,
) {
  const current = useRef({ draft, recover });
  current.current = { draft, recover };
  useEffect(
    () => () => {
      const { draft, recover } = current.current;
      if (draft.text || draft.attachment) recover?.(draft);
    },
    [],
  );
  return () => {
    current.current.draft = { text: '' };
  };
}

type EditFields = Pick<CommentView, 'body' | 'editedAt' | 'state' | 'pendingReview'>;
type EditSnapshot = { scope: string; previous: EditFields[]; receipt: EditFields };
function fields(comment: CommentView): EditFields {
  return {
    body: comment.body,
    editedAt: comment.editedAt,
    state: comment.state,
    pendingReview: comment.pendingReview,
  };
}
function same(a: EditFields, b: EditFields) {
  return (
    a.body === b.body &&
    (a.editedAt ?? null) === (b.editedAt ?? null) &&
    a.state === b.state &&
    a.pendingReview === b.pendingReview
  );
}

/** Flat edit receipts do not carry the actual reply tree. Overlay only confirmed changed fields,
 * preserving the authorized source's replies, reactions and other metadata. */
export function useCommentEditProjection(source: CommentView, viewerId?: string) {
  const [snapshot, setSnapshot] = useState<EditSnapshot | null>(null);
  const current = fields(source);
  const scope = JSON.stringify([source.postId, source.id, viewerId]);
  const own = !!viewerId && source.isOwn === true && source.authorId === viewerId;
  const compatible =
    own &&
    !!snapshot &&
    snapshot.scope === scope &&
    snapshot.previous.some((value) => same(current, value)) &&
    !same(current, snapshot.receipt);
  if (snapshot && !compatible) setSnapshot(null);
  const comment = compatible && snapshot ? { ...source, ...snapshot.receipt } : source;
  function accept(receipt: CommentView) {
    if (
      !own ||
      receipt.isOwn !== true ||
      receipt.id !== source.id ||
      receipt.postId !== source.postId ||
      receipt.authorId !== source.authorId
    )
      return;
    setSnapshot({
      scope,
      previous: [
        ...(compatible ? (snapshot?.previous ?? []) : []).slice(-8),
        current,
        fields(comment),
      ],
      receipt: fields(receipt),
    });
  }
  return { comment, accept };
}

export function CommentEditControl({
  comment,
  viewerId,
  windowSeconds,
  disabled,
  onSaved,
  onEditingChange,
  onRecoverDraft,
}: {
  comment: CommentView;
  viewerId: string;
  windowSeconds?: number;
  disabled?: boolean;
  onSaved: (comment: CommentView) => void;
  onEditingChange: (open: boolean) => void;
  onRecoverDraft?: (draft: RecoveredCommentDraft) => void;
}) {
  const t = useT();
  const fieldId = useId();
  const operation = useCommentRowOperation(comment.postId, comment.id, viewerId);
  const [scope, setScope] = useState<CommentEditScope | null>(null);
  const [draft, setDraft] = useState('');
  const [expired, setExpired] = useState(false);
  const eligible = canEditOwnComment(comment, viewerId, windowSeconds);
  const changed =
    scope !== null &&
    (scope.previousBody !== comment.body ||
      (scope.previousEditedAt ?? null) !== (comment.editedAt ?? null) ||
      scope.postId !== comment.postId ||
      scope.commentId !== comment.id ||
      scope.viewerId !== viewerId);
  const frozen = operation.frozen || changed;
  const clearRecovery = useRetiredCommentDraft(
    { text: scope && draft !== scope.previousBody ? draft : '' },
    onRecoverDraft,
  );
  if (!operation.ownerMatches) return null;

  function open() {
    if (!eligible || disabled || comment.body === null) return;
    setScope({
      postId: comment.postId,
      commentId: comment.id,
      viewerId,
      parentCommentId: comment.parentCommentId,
      createdAt: comment.createdAt,
      previousEditedAt: comment.editedAt,
      previousBody: comment.body,
    });
    setDraft(comment.body);
    setExpired(false);
    onEditingChange(true);
  }
  function close() {
    if (frozen) return;
    clearRecovery();
    setScope(null);
    setDraft('');
    setExpired(false);
    onEditingChange(false);
  }
  const unchanged =
    scope !== null && canonicalCommentBody(draft) === canonicalCommentBody(scope.previousBody);
  const tooLong = Array.from(draft).length > 2000;
  function submit() {
    if (!scope || frozen || disabled || unchanged || tooLong || draft.trim() === '') return;
    if (!canEditOwnComment(comment, viewerId, windowSeconds)) {
      setExpired(true);
      return;
    }
    const attemptedScope = scope;
    const attemptedBody = draft;
    operation.run(
      async () => {
        const result = await editComment(attemptedScope, attemptedBody);
        return result.ok && !confirmedCommentEdit(result.comment, attemptedScope, attemptedBody)
          ? { ok: false, code: 'COMMENT_WRITE_UNCONFIRMED' }
          : result;
      },
      (result) => {
        if ('comment' in result && result.comment) {
          clearRecovery();
          onSaved(result.comment);
          setScope(null);
          setDraft('');
          onEditingChange(false);
        }
      },
    );
  }

  if (!scope)
    return eligible ? (
      <button
        type="button"
        className="nx-btn-ghost px-8 text-xs"
        onClick={open}
        disabled={disabled === true || operation.frozen}
      >
        {t('comments.edit')}
      </button>
    ) : null;
  return (
    <div className="basis-full space-y-4 rounded-md border border-border p-8">
      <label htmlFor={fieldId} className="text-xs font-medium text-text">
        {t('comments.editText')}
      </label>
      <textarea
        id={fieldId}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        readOnly={frozen}
        rows={2}
        className="nx-input resize-y"
      />
      {operation.unconfirmed || changed ? (
        <div className="space-y-4">
          <p role="alert" className="text-xs text-danger">
            {t('comments.actionUnconfirmed')}
          </p>
          <a
            href={`/p/${comment.postId}#comments-heading`}
            target="_blank"
            rel="noreferrer"
            className="nx-focusable text-xs underline"
          >
            {t('comments.reviewThread')}
          </a>
        </div>
      ) : null}
      {expired || (!eligible && !operation.unconfirmed && !changed) ? (
        <p role="alert" className="text-xs text-danger">
          {t('comments.editWindowClosed')}
        </p>
      ) : null}
      {operation.error ? (
        <p role="alert" className="text-xs text-danger">
          {operation.error}
        </p>
      ) : null}
      {tooLong ? (
        <p role="alert" className="text-xs text-danger">
          {t('common.genericError')}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-4">
        <button
          type="button"
          className="nx-btn-secondary px-12 text-xs"
          onClick={submit}
          disabled={
            frozen || disabled === true || !eligible || unchanged || tooLong || draft.trim() === ''
          }
        >
          {operation.busy ? t('common.saving') : t('common.save')}
        </button>
        <button
          type="button"
          className="nx-btn-ghost px-12 text-xs"
          onClick={close}
          disabled={frozen}
        >
          {t('common.cancel')}
        </button>
      </div>
    </div>
  );
}
