'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { addMembers } from '../../messaging-actions';
import { Avatar } from '../../../Avatar';

/**
 * Adding people to a group.
 *
 * <h2>Partial success is the normal outcome, not an error</h2>
 * `POST /members` returns `omittedMembers`, a count of the people who could not be added because their
 * settings do not permit it. That is a **success** response: the ones who could be added were. So this
 * component reports "added 3, 1 could not be added" rather than treating a non-zero omission as a
 * failure — and it never names the omitted accounts, because naming them would report their privacy
 * setting back to the person it was set against.
 *
 * This is also why the count is worth surfacing at all rather than quietly ignoring: an admin who
 * selected four people and sees three in the roster will otherwise assume the product is broken.
 */

interface Candidate {
  userId: string;
  handle: string;
  displayName?: string;
}

export function AddMembers({
  conversationId,
  candidates,
}: {
  conversationId: string;
  candidates: Candidate[];
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [outcome, setOutcome] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  function toggle(userId: string) {
    setOutcome(null);
    setError(null);
    setSelected((previous) =>
      previous.includes(userId)
        ? previous.filter((entry) => entry !== userId)
        : [...previous, userId],
    );
  }

  function submit() {
    if (selected.length === 0 || isPending) {
      return;
    }
    setError(null);
    setOutcome(null);

    startTransition(async () => {
      const attempted = selected.length;
      const result = await addMembers(conversationId, selected);

      if (!result.ok) {
        setError(result.error ?? 'We could not add anybody to that group.');
        return;
      }

      const omitted = result.omittedMembers ?? 0;
      const added = attempted - omitted;

      setOutcome(
        omitted === 0
          ? `Added ${added === 1 ? '1 person' : `${added} people`}.`
          : `Added ${added === 1 ? '1 person' : `${added} people`}. ${
              omitted === 1 ? '1 person could not be added' : `${omitted} people could not be added`
            } — their settings control who can add them to a group.`,
      );
      setSelected([]);
      router.refresh();
    });
  }

  if (candidates.length === 0) {
    return (
      <p className="text-xs text-text-muted">
        Nobody new here — everybody found is already in this group, or no accounts matched.
      </p>
    );
  }

  return (
    <div className="space-y-8">
      <ul className="nx-card divide-y divide-border">
        {candidates.map((candidate) => {
          const name = candidate.displayName ?? candidate.handle;
          return (
            <li key={candidate.userId}>
              <label className="flex cursor-pointer items-center gap-12 p-12 transition-colors duration-fast hover:bg-surface-hover">
                <input
                  type="checkbox"
                  checked={selected.includes(candidate.userId)}
                  onChange={() => toggle(candidate.userId)}
                  className="nx-focusable size-16 shrink-0 rounded-sm border-border accent-accent"
                />
                <Avatar displayName={name} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-text">{name}</span>
                  <span className="block truncate text-xs text-text-muted">
                    @{candidate.handle}
                  </span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>

      <div className="flex flex-wrap items-center gap-8">
        <button
          type="button"
          onClick={submit}
          disabled={isPending || selected.length === 0}
          className="nx-btn-primary"
        >
          {isPending
            ? 'Adding…'
            : selected.length === 0
              ? 'Add to group'
              : `Add ${selected.length === 1 ? '1 person' : `${selected.length} people`}`}
        </button>
      </div>

      {outcome ? (
        <p aria-live="polite" className="text-xs text-text-muted">
          {outcome}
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
