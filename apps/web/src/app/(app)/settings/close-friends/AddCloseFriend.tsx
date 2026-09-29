'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useT } from '@/i18n/client';
import type { ProfileSummary } from '@/lib/types';
import { PersonRow } from '../../PersonRow';
import { addCloseFriendFromSettings } from '../own-list-actions';

export type Candidate = ProfileSummary;

type RowState = { phase: 'idle' | 'added' } | { phase: 'failed'; message: string };

/**
 * People-search results, each with an "Add" control.
 *
 * Optimistic: the row reads "Added" as soon as it is pressed, and goes back to "Add" with the reason if the server
 * refuses (most often `NOT_A_FRIEND`). On success the page is refreshed so the new close friend appears at the top of the list below.
 */
export function AddCloseFriend({ candidates }: { candidates: Candidate[] }) {
  const t = useT();
  const router = useRouter();
  const [states, setStates] = useState<Record<string, RowState>>({});
  const [status, setStatus] = useState('');

  async function add(candidate: Candidate) {
    const name = candidate.displayName ?? `@${candidate.handle}`;
    // Optimistic: "Added" now, rolled back below if the server refuses.
    setStates((current) => ({ ...current, [candidate.userId]: { phase: 'added' } }));
    setStatus(t('settings.closeFriendsPage.adding'));
    const result = await addCloseFriendFromSettings(candidate.userId);
    if (result.ok) {
      setStatus(t('settings.closeFriendsPage.added'));
      router.refresh();
      return;
    }
    const message =
      result.code === 'NOT_A_FRIEND'
        ? t('settings.closeFriendsPage.notFriend', { name })
        : (result.error ?? t('settings.closeFriendsPage.addFailed'));
    setStates((current) => ({ ...current, [candidate.userId]: { phase: 'failed', message } }));
    setStatus('');
  }

  return (
    <>
      <p role="status" className="sr-only">
        {status}
      </p>
      <ul className="divide-y divide-border rounded-md border border-border">
        {candidates.map((candidate) => {
          const state = states[candidate.userId] ?? { phase: 'idle' };
          const name = candidate.displayName ?? `@${candidate.handle}`;
          return (
            <li key={candidate.userId}>
              <PersonRow
                summary={candidate}
                action={
                  <div className="flex flex-col items-end gap-4">
                    {state.phase === 'added' ? (
                      <p className="text-xs text-text-muted">
                        {t('settings.closeFriendsPage.added')}
                      </p>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void add(candidate)}
                        aria-label={`${t('settings.closeFriendsPage.add')}: ${name}`}
                        className="nx-btn-secondary px-12 text-xs"
                      >
                        {t('settings.closeFriendsPage.add')}
                      </button>
                    )}
                    {state.phase === 'failed' ? (
                      <p role="alert" className="max-w-56 text-end text-xs text-danger">
                        {state.message}
                      </p>
                    ) : null}
                  </div>
                }
              />
            </li>
          );
        })}
      </ul>
    </>
  );
}
