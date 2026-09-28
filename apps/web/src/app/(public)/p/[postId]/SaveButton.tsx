'use client';

import { useState, useTransition } from 'react';
import { savePost, unsavePost } from '@/app/(app)/bookmark-actions';
import { useT } from '@/i18n/client';

/**
 * Saves or unsaves a post from its detail page.
 *
 * The initial saved state is not on `PostView` (a bookmark is private and deliberately absent from the
 * post projection), so the control starts from "Save" and tracks its own state after the first action.
 * Both server calls are idempotent, so starting from the wrong assumption is harmless — saving an
 * already-saved post is a no-op, and the reverse for unsaving.
 */
export function SaveButton({ postId }: { postId: string }) {
  const t = useT();
  const [saved, setSaved] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function toggle() {
    setError(null);
    const next = !saved;
    startTransition(async () => {
      const result = next ? await savePost(postId) : await unsavePost(postId);
      if (result.ok) {
        setSaved(next);
      } else {
        setError(result.error ?? t('post.actionFailed'));
      }
    });
  }

  return (
    <>
      {error ? (
        <span role="alert" className="text-xs text-danger">
          {error}
        </span>
      ) : null}
      <button
        type="button"
        onClick={toggle}
        disabled={isPending}
        aria-pressed={saved}
        className={`nx-btn-ghost px-12 text-xs ${saved ? 'text-accent' : ''}`}
      >
        {saved ? t('post.savedState') : t('common.save')}
      </button>
    </>
  );
}
