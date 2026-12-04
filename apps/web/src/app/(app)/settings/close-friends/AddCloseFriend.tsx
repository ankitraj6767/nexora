'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import type { ProfileSummary } from '@/lib/types';
import { PersonRow } from '../../PersonRow';
import { addCloseFriendFromSettings } from '../own-list-actions';

export type Candidate = ProfileSummary;

type RowState =
  | { phase: 'idle' | 'adding' | 'added' | 'unconfirmed' }
  | { phase: 'failed'; message: string };

/**
 * People-search results, each with an "Add" control.
 *
 * Only a confirmed result becomes "Added". A lost confirmation leaves the row locked
 * until the reader explicitly opens their private list, without repeating the action.
 */
export function AddCloseFriend({ candidates }: { candidates: Candidate[] }) {
  const t = useT();
  const router = useRouter();
  const [states, setStates] = useState<Record<string, RowState>>({});
  const locked = useRef(new Set<string>());
  const [status, setStatus] = useState('');

  async function add(candidate: Candidate) {
    const name = candidate.displayName ?? `@${candidate.handle}`;
    if (locked.current.has(candidate.userId)) return;
    locked.current.add(candidate.userId);
    setStates((current) => ({ ...current, [candidate.userId]: { phase: 'adding' } }));
    setStatus(t('settings.closeFriendsPage.adding'));
    const result = await addCloseFriendFromSettings(candidate.userId).catch(() => ({
      ok: false,
      code: 'OUTCOME_UNCONFIRMED',
      error: undefined,
    }));
    if (result.ok) {
      setStates((current) => ({ ...current, [candidate.userId]: { phase: 'added' } }));
      setStatus(t('settings.closeFriendsPage.added'));
      router.refresh();
      return;
    }
    if (result.code === 'OUTCOME_UNCONFIRMED') {
      setStates((current) => ({ ...current, [candidate.userId]: { phase: 'unconfirmed' } }));
      setStatus('');
      return;
    }
    locked.current.delete(candidate.userId);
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
                    ) : state.phase === 'unconfirmed' ? (
                      <>
                        <p role="alert" className="max-w-56 text-end text-xs text-danger">
                          {t('settings.closeFriendsPage.addUnconfirmed')}
                        </p>
                        <a href="/settings/close-friends" className="nx-btn-secondary px-12 text-xs">
                          {t('settings.closeFriendsPage.checkList')}
                        </a>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void add(candidate)}
                        aria-label={`${t('settings.closeFriendsPage.add')}: ${name}`}
                        disabled={state.phase === 'adding'}
                        className="nx-btn-secondary px-12 text-xs"
                      >
                        {state.phase === 'adding'
                          ? t('settings.closeFriendsPage.adding')
                          : t('settings.closeFriendsPage.add')}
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
