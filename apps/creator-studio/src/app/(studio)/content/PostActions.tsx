'use client';

import { useRef, useState } from 'react';
import { deletePost, readDeletePost, type DeleteState } from './actions';

export function PostActions({
  postId,
  pageId,
  onDeleted,
}: {
  postId: string;
  pageId?: string;
  onDeleted: () => void;
}) {
  const [state, setState] = useState<DeleteState>({});
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const gate = useRef(false);
  const target = { postId, ...(pageId ? { pageId } : {}) };
  async function remove() {
    if (gate.current || state.check || !confirming) return;
    gate.current = true;
    setPending(true);
    setState({});
    try {
      const result = await deletePost(target);
      if (result.deletedId === postId) onDeleted();
      else setState(result);
    } catch {
      setState({
        error: 'Deletion could not be confirmed. Check the current post before trying again.',
        check: true,
      });
    } finally {
      gate.current = false;
      setPending(false);
    }
  }
  async function check() {
    if (gate.current || !state.check) return;
    gate.current = true;
    setPending(true);
    try {
      const result = await readDeletePost(target);
      if (result === 'available') {
        setState({
          error: 'The post is still published. You may explicitly confirm deletion again.',
        });
        setConfirming(false);
      } else if (result === 'unavailable') {
        setUnavailable(true);
        setState({
          error: 'The post is unavailable. That does not confirm deletion. Refresh your posts.',
          check: true,
        });
      } else
        setState({
          error: 'The current post could not be confirmed. Check it again before retrying.',
          check: true,
        });
    } catch {
      setState({
        error: 'The current post could not be confirmed. Check it again before retrying.',
        check: true,
      });
    } finally {
      gate.current = false;
      setPending(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-8">
      {state.error && (
        <span role="alert" className="text-xs text-danger">
          {state.error}
        </span>
      )}
      {state.check ? (
        unavailable ? (
          <button
            type="button"
            className="nx-btn-secondary text-xs"
            onClick={() => window.location.reload()}
          >
            Refresh posts
          </button>
        ) : (
          <button
            type="button"
            className="nx-btn-secondary text-xs"
            disabled={pending}
            onClick={check}
          >
            Check current post
          </button>
        )
      ) : confirming ? (
        <form
          className="flex items-center gap-8"
          onSubmit={(event) => {
            event.preventDefault();
            void remove();
          }}
        >
          <span className="text-xs text-text-muted">Delete this post permanently?</span>
          <button type="submit" className="nx-btn-danger px-8 text-xs" disabled={pending}>
            {pending ? 'Deleting…' : 'Confirm'}
          </button>
          <button
            type="button"
            className="nx-btn-ghost px-8 text-xs"
            disabled={pending}
            onClick={() => setConfirming(false)}
          >
            Cancel
          </button>
        </form>
      ) : (
        <button
          type="button"
          className="nx-btn-ghost px-8 text-xs"
          disabled={pending}
          onClick={() => {
            setConfirming(true);
            setState({});
          }}
        >
          Delete
        </button>
      )}
    </div>
  );
}
