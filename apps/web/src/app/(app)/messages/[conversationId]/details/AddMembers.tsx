'use client';

import { useRef, useState, useTransition } from 'react';
import { GroupReceiptLink } from './GroupReceiptLink';
import { useT } from '@/i18n/client';
import { addMembers } from '../../messaging-actions';
import { Avatar } from '../../../Avatar';

/**
 * Adding people to a group.
 *
 * <h2>Partial success is the normal outcome, not an error</h2>
 * `POST /members` returns `omittedMembers`, a count of the people who could not be added because their
 * settings do not permit it. That is a confirmed response, not a generic failure. The server may
 * also skip somebody already present, and its roster is capped, so subtracting the omitted count
 * from the selection would not prove how many new memberships were created. Report only the exact
 * omission count and reopen the authorized roster, never the omitted identities.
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
  const t = useT();
  const [selected, setSelected] = useState<string[]>([]);
  const [outcome, setOutcome] = useState<{ omitted: number } | null>(null);
  const [needsReview, setNeedsReview] = useState(false);
  const started = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const detailsHref = `/messages/${encodeURIComponent(conversationId)}/details`;

  function toggle(userId: string) {
    if (started.current) return;
    setOutcome(null);
    setError(null);
    setSelected((previous) =>
      previous.includes(userId)
        ? previous.filter((entry) => entry !== userId)
        : [...previous, userId],
    );
  }

  function submit() {
    if (selected.length === 0 || isPending || started.current) return;
    started.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const attempted = selected.length;
        const result = await addMembers(conversationId, selected);
        if (
          result.ok &&
          typeof result.omittedMembers === 'number' &&
          Number.isSafeInteger(result.omittedMembers) &&
          result.omittedMembers >= 0 &&
          result.omittedMembers <= attempted
        ) {
          setOutcome({ omitted: result.omittedMembers });
          return;
        }
        if (result.ok || result.code === 'GROUP_MUTATION_UNCONFIRMED') {
          setNeedsReview(true);
          return;
        }
        started.current = false;
        setError(result.error ?? t('messages.addFailed'));
      } catch {
        setNeedsReview(true);
      }
    });
  }

  if (outcome)
    return (
      <div className="space-y-8">
        <p aria-live="polite" className="text-xs text-text-muted">
          {t('messages.groupAddConfirmed')}
          {outcome.omitted > 0 ? (
            <> {t('messages.addOmitted', { count: outcome.omitted })}</>
          ) : null}
        </p>
        <GroupReceiptLink
          href={detailsHref}
          label={t('messages.reviewGroupDetails')}
          auto={outcome.omitted === 0}
        />
      </div>
    );
  if (needsReview)
    return (
      <div className="space-y-8">
        <p role="alert" className="text-xs text-danger">
          {t('messages.groupMutationUnconfirmed')}
        </p>
        <GroupReceiptLink
          href={detailsHref}
          label={t('messages.reviewGroupDetails')}
          auto={false}
        />
      </div>
    );

  if (candidates.length === 0) {
    return <p className="text-xs text-text-muted">{t('messages.addNobody')}</p>;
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
                  disabled={isPending}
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
            ? t('messages.adding')
            : selected.length === 0
              ? t('messages.addToGroup')
              : t('messages.addCount', { count: selected.length })}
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
