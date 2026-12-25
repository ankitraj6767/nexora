'use client';

import { useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { Dialog } from '@/app/_ui/Dialog';
import { Avatar } from '@/app/(app)/Avatar';
import { searchMessagePeople } from '@/app/(app)/messages/new/people-search-actions';
import { inviteToCommunity } from '@/app/(app)/communities/community-actions';

type Candidate = { userId: string; handle: string; displayName?: string };
type Outcome = { state: 'sent' | 'unconfirmed' | 'error'; text?: string };
export function CommunityInvitePicker({
  communityId,
  viewerId,
}: {
  communityId: string;
  viewerId: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [searched, setSearched] = useState('');
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [partial, setPartial] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const lock = useRef(false);

  function search() {
    const value = query.trim();
    if (!value || lock.current || changed) return;
    lock.current = true;
    setError(null);
    setCandidates(null);
    setSearched(value);
    setPartial(false);
    startTransition(async () => {
      try {
        const result = await searchMessagePeople(viewerId, value);
        if (result.ok) {
          setCandidates(result.candidates);
          setPartial(result.partial);
        } else if (result.reason === 'changed') {
          setChanged(true);
          setCandidates(null);
        } else setError(t('messages.peopleSearchFailed'));
      } catch {
        setError(t('messages.peopleSearchFailed'));
      } finally {
        lock.current = false;
      }
    });
  }
  function invite(user: Candidate) {
    const previous = outcomes[user.userId];
    if (lock.current || changed || previous?.state === 'sent' || previous?.state === 'unconfirmed')
      return;
    lock.current = true;
    setBusyId(user.userId);
    startTransition(async () => {
      let outcome: Outcome;
      try {
        const receipt = await inviteToCommunity(communityId, user.userId, viewerId);
        if (receipt.ok && receipt.inviteId) outcome = { state: 'sent' };
        else if (receipt.code === 'COMMUNITY_SCOPE_CHANGED') {
          setChanged(true);
          setCandidates(null);
          return;
        } else if (receipt.code === 'INVITE_UNCONFIRMED' || receipt.ok)
          outcome = { state: 'unconfirmed' };
        else outcome = { state: 'error', text: receipt.error ?? t('communities.actionFailed') };
      } catch {
        outcome = { state: 'unconfirmed' };
      } finally {
        lock.current = false;
        setBusyId(null);
      }
      setOutcomes((current) => ({ ...current, [user.userId]: outcome }));
    });
  }
  function close() {
    if (lock.current) return;
    setOpen(false);
    setCandidates(null);
    setQuery('');
    setSearched('');
    setError(null);
    setPartial(false);
  }

  return (
    <>
      <button type="button" className="nx-btn-secondary" onClick={() => setOpen(true)}>
        {t('communities.invites.invitePeople')}
      </button>
      <Dialog
        open={open}
        onClose={close}
        title={t('communities.invites.invitePeople')}
        description={t('communities.invites.inviteLead')}
      >
        {changed ? (
          <p role="alert" className="text-sm text-danger">
            {t('communities.invites.inviteAccountChanged')}
          </p>
        ) : (
          <div className="space-y-12">
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                search();
              }}
            >
              <label htmlFor={`community-invite-search-${communityId}`} className="nx-label">
                {t('messages.peopleSearchLabel')}
              </label>
              <div className="flex flex-wrap items-center gap-8">
                <input
                  id={`community-invite-search-${communityId}`}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  maxLength={200}
                  placeholder={t('messages.peopleSearchPlaceholder')}
                  className="nx-input min-w-0 flex-1"
                  disabled={pending}
                />
                <button
                  type="submit"
                  disabled={pending || !query.trim()}
                  className="nx-btn-primary"
                >
                  {t('common.search')}
                </button>
              </div>
            </form>
            {error ? (
              <p role="alert" className="text-sm text-danger">
                {error}
              </p>
            ) : null}
            {pending && busyId === null ? (
              <p aria-busy="true" className="text-sm text-text-muted">
                {t('common.loading')}
              </p>
            ) : null}
            {partial ? (
              <p role="status" className="text-xs text-text-muted">
                {t('search.partial')}
              </p>
            ) : null}
            {candidates?.length === 0 ? (
              <p className="text-sm text-text-muted">
                {t('messages.peopleNone', { query: searched })} {t('messages.peopleNoneHint')}
              </p>
            ) : null}
            {candidates && candidates.length > 0 ? (
              <ul className="max-h-[45vh] divide-y divide-border overflow-y-auto">
                {candidates.map((candidate) => {
                  const outcome = outcomes[candidate.userId];
                  return (
                    <li key={candidate.userId} className="flex flex-wrap items-center gap-8 py-8">
                      <Avatar displayName={candidate.displayName ?? candidate.handle} size="sm" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">
                          {candidate.displayName ?? candidate.handle}
                        </p>
                        <p className="truncate text-xs text-text-muted">@{candidate.handle}</p>
                      </div>
                      {outcome?.state === 'sent' ? (
                        <span role="status" className="text-xs text-text">
                          {t('communities.invites.inviteSent')}
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => invite(candidate)}
                          disabled={pending || outcome?.state === 'unconfirmed'}
                          className="nx-btn-secondary text-xs"
                        >
                          {busyId === candidate.userId
                            ? t('communities.invites.sendingInvite')
                            : t('communities.invites.sendInvite')}
                        </button>
                      )}
                      {outcome?.state === 'unconfirmed' ? (
                        <p role="alert" className="w-full break-words text-xs text-danger">
                          {t('communities.invites.inviteUnconfirmed')}
                        </p>
                      ) : null}
                      {outcome?.state === 'error' ? (
                        <p role="alert" className="w-full break-words text-xs text-danger">
                          {outcome.text}
                        </p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
        )}
        <div className="mt-12 flex justify-end">
          <button type="button" disabled={pending} className="nx-btn-ghost" onClick={close}>
            {t('common.done')}
          </button>
        </div>
      </Dialog>
    </>
  );
}
