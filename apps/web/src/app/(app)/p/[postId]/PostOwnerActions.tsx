'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { deletePost } from './comment-actions';

/**
 * Delete, for the post's own author.
 *
 * <h2>Two steps, and not optimistic</h2>
 * Brief §81 forbids optimistic updates for anything consequential, and §44 asks for a confirmation on
 * destructive actions. Deleting a post is irreversible — there is no undo endpoint and no trash — so the
 * button asks first and only navigates once the server has agreed.
 *
 * The confirmation is inline rather than a `window.confirm`: the native dialog is unstyleable, reads
 * badly to screen readers in some browsers, and cannot say what is actually about to happen.
 *
 * <h2>Why edit is not here</h2>
 * `PATCH /api/v1/posts/{postId}` exists and works. An edit control is deliberately left out for now
 * because editing needs the "readers must see this was edited" treatment to be complete: `editedAt` is
 * already rendered on this page and in the feed, so the display half is done, but an editor also needs
 * to preserve the entity spans the server re-extracts on write, and shipping a box that silently
 * reflows mentions is worse than shipping no box. Tracked in TODO.md.
 */
export function PostOwnerActions({ postId }: { postId: string }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function remove() {
    setError(null);
    startTransition(async () => {
      const result = await deletePost(postId);
      if (result.ok) {
        // Confirmed by the server before leaving. The post is gone, so this route now 404s.
        router.push('/feed');
      } else {
        setError(result.error ?? 'We could not delete that post.');
        setConfirming(false);
      }
    });
  }

  if (confirming) {
    return (
      <div className="flex flex-col items-end gap-4">
        <p aria-live="polite" className="text-xs text-text">
          Delete this post? This cannot be undone.
        </p>
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => setConfirming(false)}
            disabled={isPending}
            className="nx-btn-secondary px-12 text-xs"
          >
            Keep it
          </button>
          <button
            type="button"
            onClick={remove}
            disabled={isPending}
            className="nx-btn-danger px-12 text-xs"
          >
            <span aria-live="polite">{isPending ? 'Deleting…' : 'Delete'}</span>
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
      <button
        type="button"
        onClick={() => setConfirming(true)}
        className="nx-btn-ghost px-12 text-xs text-danger hover:text-danger"
      >
        Delete
      </button>
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
