'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { brand } from '@nexora/design-tokens';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import { inviteToEvent } from '@/app/(app)/events/event-actions';
import { settleEventInvite } from '@/lib/event-invite-settlement';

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
  expectedHostId,
  viewerId,
  candidates,
}: {
  eventId: string;
  expectedHostId: string;
  viewerId: string;
  candidates: InviteCandidate[];
}) {
  const t = useT();
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const sendLocked = useRef(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const mounted = useRef(false),
    retired = useRef(false);
  const initialScope = useRef(JSON.stringify([eventId, expectedHostId, viewerId]));
  const revision = useRef(0);
  const renderRevision = revision.current;
  const activeViewer = useReactionViewer();
  if (
    activeViewer !== viewerId ||
    initialScope.current !== JSON.stringify([eventId, expectedHostId, viewerId])
  )
    retired.current = true;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const candidateIds = new Set(candidates.map((candidate) => candidate.userId));
  const candidateKey = JSON.stringify([...candidateIds].sort());
  const latestCandidateKey = useRef(candidateKey);
  latestCandidateKey.current = candidateKey;
  const selectionChanged = [...chosen].some((id) => !candidateIds.has(id));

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

  if (retired.current) return null;
  if (candidates.length === 0 && chosen.size === 0 && !unconfirmed && !pending && !receipt) {
    return (
      <p className="text-sm text-text-muted">
        {t('events.invite.noFriends', { brand: brand.name })}
      </p>
    );
  }

  const toggle = (userId: string) => {
    if (
      sendLocked.current ||
      retired.current ||
      !candidateIds.has(userId) ||
      latestCandidateKey.current !== candidateKey
    )
      return;
    revision.current++;
    setChosen((current) => {
      const next = new Set(current);
      if (next.has(userId)) {
        next.delete(userId);
      } else if (next.size < MAX_PER_SEND) {
        next.add(userId);
      }
      return next;
    });
  };

  const send = () => {
    if (
      sendLocked.current ||
      retired.current ||
      chosen.size === 0 ||
      selectionChanged ||
      revision.current !== renderRevision ||
      latestCandidateKey.current !== candidateKey
    )
      return;
    const selected = [...chosen];
    sendLocked.current = true;
    setPending(true);
    setError(null);
    setReceipt(null);
    void (async () => {
      try {
        const result = await settleEventInvite(
          (ids) => inviteToEvent({ eventId, expectedHostId, expectedViewerId: viewerId }, ids),
          selected,
        );
        if (!mounted.current || retired.current) return;
        if (result.kind === 'unconfirmed') {
          setUnconfirmed(true);
          return;
        }
        sendLocked.current = false;
        if (result.kind === 'rejected') {
          setError(result.error ?? t('events.invite.sendError'));
          return;
        }
        const { sent, skipped } = result;
        setReceipt(
          `${sent === 0 ? t('events.invite.noneSent') : t('events.invite.sent', { count: sent })}${skipped > 0 ? t('events.invite.skippedSuffix', { count: skipped }) : t('events.invite.fullStop')}`,
        );
        revision.current++;
        setChosen(new Set());
      } catch {
        if (mounted.current && !retired.current) setUnconfirmed(true);
      } finally {
        if (mounted.current && !retired.current) setPending(false);
      }
    })();
  };

  return (
    <div className="space-y-12">
      <div>
        <label htmlFor="invite-search" className="nx-label">
          {t('events.invite.findFriend')}
        </label>
        <input
          id="invite-search"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="nx-input"
          autoComplete="off"
          disabled={pending || unconfirmed}
        />
      </div>
      <ul
        aria-label={t('events.invite.listLabel')}
        className="max-h-[320px] divide-y divide-border overflow-y-auto rounded-md border border-border"
      >
        {shown.map((candidate) => (
          <li key={candidate.userId}>
            <label className="flex cursor-pointer items-center gap-12 p-12 hover:bg-surface-hover">
              <input
                type="checkbox"
                checked={chosen.has(candidate.userId)}
                disabled={pending || unconfirmed}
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
          <li className="p-12 text-sm text-text-muted">{t('events.invite.noMatch', { query })}</li>
        ) : null}
      </ul>
      <div aria-live="polite" className="text-sm">
        {unconfirmed ? (
          <div className="space-y-8">
            <p role="alert" className="text-danger">
              {t('events.invite.sendUnconfirmed')}
            </p>
            <button
              type="button"
              className="nx-btn-secondary"
              onClick={() => window.location.reload()}
            >
              {t('events.invite.reload')}
            </button>
          </div>
        ) : selectionChanged ? (
          <div role="alert" className="space-y-8">
            <p>{t('events.invite.selectionChanged')}</p>
            <button
              type="button"
              className="nx-btn-secondary"
              disabled={pending}
              onClick={() => {
                if (sendLocked.current || retired.current) return;
                revision.current++;
                setChosen(new Set());
              }}
            >
              {t('events.invite.clearSelection')}
            </button>
          </div>
        ) : error ? (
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
        disabled={pending || unconfirmed || selectionChanged || chosen.size === 0}
        onClick={send}
      >
        <span aria-live="polite">
          {pending
            ? t('common.sending')
            : chosen.size === 0
              ? t('events.invite.choose')
              : t('events.invite.inviteCount', { count: chosen.size })}
        </span>
      </button>
    </div>
  );
}
