'use client';

import { useActionState } from 'react';
import { setPageState, type StateActionState } from '../actions';
import type { PageState } from '@/lib/types';

/**
 * Publish / unpublish control.
 *
 * A page's state decides whether it exists for everyone else, so it is its own control rather than a
 * field in the edit form — the server keeps it separate for the same reason, so it cannot be changed
 * by accident inside a larger save. The button offered depends on the current state: a draft or
 * unpublished page can be published, a published one can be taken down.
 */
export function PageStateControl({ pageId, state }: { pageId: string; state: PageState }) {
  const [result, action, pending] = useActionState<StateActionState, FormData>(setPageState, {});

  const target: PageState = state === 'PUBLISHED' ? 'UNPUBLISHED' : 'PUBLISHED';
  const label = state === 'PUBLISHED' ? 'Unpublish' : 'Publish';

  return (
    <form action={action} className="flex items-center gap-12">
      <input type="hidden" name="pageId" value={pageId} />
      <input type="hidden" name="state" value={target} />
      <button
        type="submit"
        className={target === 'PUBLISHED' ? 'nx-btn-primary' : 'nx-btn-secondary'}
        disabled={pending}
      >
        {pending ? 'Working…' : label}
      </button>
      {result.error ? <span className="text-xs text-danger">{result.error}</span> : null}
    </form>
  );
}
