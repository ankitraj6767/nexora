'use client';

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { inviteToEvent } from '@/app/(app)/events/event-actions';

export interface InviteCandidate {
  userId: string;
  handle: string;
  displayName: string;
}

/** The invite API takes a list; this is the size one request is allowed to carry from here. */
const MAX_PER_SEND = 50;

/**
 * Invite friends to an event. Host or co-host.
 *
 * <h2>The receipt reports a count, never who or why</h2>
 * Each invitee is gated on their own `privacy.events.who_can_invite`. Anybody whose setting refuses this host is
 * skipped and the receipt says how many — and deliberately not which, because naming them would turn this form
 * into a probe for other people's privacy settings.
 */
export function InvitePanel({
  eventId,
  candidates,
}: {
  eventId: string;
  candidates: InviteCandidate[];
}) {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle === ''
      ? candidates
      : candidates.filter(
          (candidate) =>
            candidate.displayName.toLowerCase().includes(needle) ||
            candidate.handle.toLowerCase().includes(needle),
        );
  }, [candidates, query]);

  if (candidates.length === 0) {
    return (
      <p className="text-sm text-text-muted">
        Invitations go to your friends. Once you have friends on Nexora, you can invite them here.
      </p>
    );
  }

  const toggle = (userId: string) =>
    setChosen((current) => {
      const next = new Set(current);
      if (next.has(userId)) {
        next.delete(userId);
      } else if (next.size < MAX_PER_SEND) {
        next.add(userId);
      }
      return next;
    });

  const send = () => {
    setError(null);
    setReceipt(null);
    startTransition(async () => {
      const result = await inviteToEvent(eventId, [...chosen]);
      if (!result.ok || !result.receipt) {
        setError(result.error ?? 'We could not send those invitations.');
        return;
      }
      const sent = result.receipt.invited.length;
      const skipped = result.receipt.skipped;
      setReceipt(
        `${sent === 0 ? 'No invitations sent' : `Invited ${sent} ${sent === 1 ? 'person' : 'people'}`}${
          skipped > 0
            ? `. ${skipped} couldn’t be invited — their settings or an earlier invitation meant it wasn’t sent.`
            : '.'
        }`,
      );
      setChosen(new Set());
      router.refresh();
    });
  };

  return (
    <div className="space-y-12">
      <div>
        <label htmlFor="invite-search" className="nx-label">
          Find a friend
        </label>
        <input
          id="invite-search"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="nx-input"
          autoComplete="off"
        />
      </div>
      <ul
        aria-label="Friends you can invite"
        className="max-h-[320px] divide-y divide-border overflow-y-auto rounded-md border border-border"
      >
        {shown.map((candidate) => (
          <li key={candidate.userId}>
            <label className="flex cursor-pointer items-center gap-12 p-12 hover:bg-surface-hover">
              <input
                type="checkbox"
                checked={chosen.has(candidate.userId)}
                onChange={() => toggle(candidate.userId)}
                className="nx-focusable size-16 accent-accent"
              />
              <span className="min-w-0">
                <span className="block truncate text-sm text-text">{candidate.displayName}</span>
                <span className="block truncate text-xs text-text-muted">@{candidate.handle}</span>
              </span>
            </label>
          </li>
        ))}
        {shown.length === 0 ? (
          <li className="p-12 text-sm text-text-muted">No friends match “{query}”.</li>
        ) : null}
      </ul>
      <div aria-live="polite" className="text-sm">
        {error ? (
          <p role="alert" className="text-danger">
            {error}
          </p>
        ) : receipt ? (
          <p role="status" className="text-text">
            {receipt}
          </p>
        ) : null}
      </div>
      <button
        type="button"
        className="nx-btn-primary"
        disabled={pending || chosen.size === 0}
        onClick={send}
      >
        <span aria-live="polite">
          {pending
            ? 'Sending…'
            : chosen.size === 0
              ? 'Choose people to invite'
              : `Invite ${chosen.size}`}
        </span>
      </button>
    </div>
  );
}
