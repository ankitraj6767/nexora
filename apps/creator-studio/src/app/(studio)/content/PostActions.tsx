'use client';

import { useActionState, useState } from 'react';
import { deletePost, type DeleteState } from './actions';

/**
 * Per-post actions on the content library.
 *
 * Delete is destructive and irreversible, so it is a two-tap confirmation rather than a single button:
 * the first tap reveals "Confirm" and "Cancel", the second performs it. The confirmation lives in
 * client state; the delete itself is a server action, so the token stays server-side.
 */
export function PostActions({ postId }: { postId: string }) {
  const [state, action, pending] = useActionState<DeleteState, FormData>(deletePost, {});
  const [confirming, setConfirming] = useState(false);

  if (state.deletedId === postId) {
    return <span className="text-xs text-text-subtle">Deleted</span>;
  }

  if (!confirming) {
    return (
      <div className="flex items-center gap-8">
        {state.error ? <span className="text-xs text-danger">{state.error}</span> : null}
        <button
          type="button"
          className="nx-btn-ghost px-8 text-xs"
          onClick={() => setConfirming(true)}
        >
          Delete
        </button>
      </div>
    );
  }

  return (
    <form action={action} className="flex items-center gap-8">
      <input type="hidden" name="postId" value={postId} />
      <span className="text-xs text-text-muted">Delete this post?</span>
      <button type="submit" className="nx-btn-danger px-8 text-xs" disabled={pending}>
        {pending ? 'Deleting…' : 'Confirm'}
      </button>
      <button
        type="button"
        className="nx-btn-ghost px-8 text-xs"
        onClick={() => setConfirming(false)}
        disabled={pending}
      >
        Cancel
      </button>
    </form>
  );
}
