'use client';

import { useActionState, useId, useState } from 'react';
import { deleteMedia, saveAltText, type AltTextState, type DeleteMediaState } from './actions';

/**
 * Alt text and delete for one library item.
 *
 * Alt text opens in place and says plainly that blank clears it. Delete is a two-step confirmation, and the
 * question says what deleting a used file does — the post or profile that shows it will show nothing — because
 * that is the consequence a person would not guess.
 */
export function MediaItemControls({
  assetId,
  altText,
  canDescribe,
  inUse,
}: {
  assetId: string;
  altText?: string;
  /** Only images, GIFs and videos have a description. */
  canDescribe: boolean;
  inUse: boolean;
}) {
  const [altState, altAction, altPending] = useActionState<AltTextState, FormData>(saveAltText, {});
  const [deleteState, deleteAction, deletePending] = useActionState<DeleteMediaState, FormData>(
    deleteMedia,
    {},
  );
  /*
   * The editor is open while the action state is the one it was opened against: a save produces a new state
   * object, which closes it, and opening it again records that new state.
   */
  const [openedAt, setOpenedAt] = useState<AltTextState | null>(null);
  // A failed save carries no `saved`, so the editor stays open showing the error.
  const editing = openedAt !== null && (openedAt === altState || altState.saved === undefined);
  const [confirming, setConfirming] = useState(false);
  const fieldId = useId();

  if (deleteState.done) {
    return (
      <p role="status" className="text-xs text-text-subtle">
        Deleted
      </p>
    );
  }

  const current = altState.saved ?? altText ?? '';

  return (
    <div className="space-y-8">
      {canDescribe ? (
        editing ? (
          <form action={altAction} className="space-y-8">
            <input type="hidden" name="assetId" value={assetId} />
            <label htmlFor={fieldId} className="nx-label">
              Description (alt text)
            </label>
            <textarea
              id={fieldId}
              name="altText"
              rows={3}
              maxLength={1000}
              className="nx-input resize-y text-sm"
              defaultValue={current}
              aria-describedby={`${fieldId}-hint`}
            />
            <p id={`${fieldId}-hint`} className="text-xs text-text-subtle">
              Describe what’s in it for people who can’t see it. Leave empty to remove the
              description.
            </p>
            {altState.error ? (
              <p role="alert" className="text-xs text-danger">
                {altState.error}
              </p>
            ) : null}
            <div className="flex gap-8">
              <button type="submit" className="nx-btn-primary px-12 text-xs" disabled={altPending}>
                {altPending ? 'Saving…' : 'Save'}
              </button>
              <button
                type="button"
                className="nx-btn-ghost px-8 text-xs"
                onClick={() => setOpenedAt(null)}
                disabled={altPending}
              >
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <div className="space-y-4">
            <p className="text-xs text-text-muted">
              {current ? (
                <>
                  <span className="font-medium text-text">Alt text:</span> {current}
                </>
              ) : (
                <span className="text-warning">No description</span>
              )}
            </p>
            {altState.saved !== undefined ? (
              <p role="status" className="text-xs text-success">
                Description saved.
              </p>
            ) : null}
            <button
              type="button"
              className="nx-btn-ghost px-8 text-xs"
              onClick={() => setOpenedAt(altState)}
            >
              {current ? 'Edit description' : 'Add description'}
            </button>
          </div>
        )
      ) : null}

      {confirming ? (
        <form action={deleteAction} className="flex flex-wrap items-center gap-8">
          <input type="hidden" name="assetId" value={assetId} />
          <span className="text-xs text-text-muted">
            {inUse
              ? 'Delete it? Where it’s used, it will show as missing.'
              : 'Delete this file permanently?'}
          </span>
          {deleteState.error ? (
            <span role="alert" className="text-xs text-danger">
              {deleteState.error}
            </span>
          ) : null}
          <button type="submit" className="nx-btn-danger px-12 text-xs" disabled={deletePending}>
            {deletePending ? 'Deleting…' : 'Confirm'}
          </button>
          <button
            type="button"
            className="nx-btn-ghost px-8 text-xs"
            onClick={() => setConfirming(false)}
            disabled={deletePending}
          >
            Cancel
          </button>
        </form>
      ) : (
        <button
          type="button"
          className="nx-btn-ghost px-8 text-xs"
          onClick={() => setConfirming(true)}
        >
          Delete
        </button>
      )}
    </div>
  );
}
