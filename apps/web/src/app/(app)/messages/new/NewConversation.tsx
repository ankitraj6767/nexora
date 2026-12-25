'use client';

import { useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { createGroup, openDirect } from '../messaging-actions';
import { Avatar } from '../../Avatar';

/**
 * Choosing who to talk to.
 *
 * <h2>One person is a different action from several</h2>
 * Not a UI shortcut — they are different endpoints with different semantics.
 * `POST /conversations/direct` is idempotent and returns the *existing* conversation if there is one,
 * which is what stops a second attempt from splitting a history in two. `POST /conversations/group`
 * always creates. So selecting exactly one person deliberately opens the direct conversation rather than
 * creating a one-person group, because the latter would strand the existing history somewhere the user
 * cannot see it.
 *
 * The consequence is that the primary button's label changes with the selection, and it says which thing
 * it will do. A single button reading "Start" that silently does one of two different things is how a
 * user ends up with a duplicate conversation they cannot explain.
 *
 * <h2>Why a group needs a title before the button works</h2>
 * The server requires one (1–120 characters). Validating it here means the requirement is felt while
 * choosing people rather than reported after, and the button is disabled with the reason stated next to
 * it rather than being enabled and failing.
 */

interface Candidate {
  userId: string;
  handle: string;
  displayName?: string;
  verified: boolean;
}

export function NewConversation({
  candidates,
  viewerId,
  onScopeChanged,
}: {
  candidates: Candidate[];
  viewerId: string;
  onScopeChanged: () => void;
}) {
  const t = useT();
  const [selected, setSelected] = useState<Candidate[]>([]);
  const [title, setTitle] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const groupStarted = useRef(false);
  const [confirmedPath, setConfirmedPath] = useState<string | null>(null);
  const [groupNeedsReview, setGroupNeedsReview] = useState(false);
  const inboxPath = '/messages';

  const isGroup = selected.length > 1;

  function toggle(candidate: Candidate) {
    if (groupStarted.current) return;
    setError(null);
    setSelected((previous) =>
      previous.some((entry) => entry.userId === candidate.userId)
        ? previous.filter((entry) => entry.userId !== candidate.userId)
        : [...previous, candidate],
    );
  }

  function start() {
    // Destructured so the compiler can see the non-empty case, rather than checking `length` and then
    // indexing — which reads as equivalent but is not, under `noUncheckedIndexedAccess`.
    const [only] = selected;
    if (!only || isPending || groupStarted.current) {
      return;
    }
    setError(null);

    if (isGroup) {
      groupStarted.current = true;
      startTransition(async () => {
        try {
          const result = await createGroup(
            title,
            selected.map((entry) => entry.userId),
            viewerId,
          );
          if (result.code === 'DRAFT_SCOPE_CHANGED') {
            onScopeChanged();
            return;
          }
          if (
            result.ok &&
            typeof result.conversationId === 'string' &&
            /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(result.conversationId) &&
            typeof result.omittedMembers === 'number' &&
            Number.isSafeInteger(result.omittedMembers) &&
            result.omittedMembers >= 0 &&
            result.omittedMembers < selected.length
          ) {
            const destination = `/messages/${result.conversationId}${result.omittedMembers > 0 ? `?omitted=${result.omittedMembers}` : ''}`;
            setConfirmedPath(destination);
            try {
              window.location.assign(destination);
            } catch {
              // The confirmed destination remains reachable without repeating creation.
            }
            return;
          }
          if (result.ok || result.code === 'GROUP_CREATION_UNCONFIRMED') {
            setGroupNeedsReview(true);
            setError(t('messages.groupCreationUnconfirmed'));
            return;
          }
          groupStarted.current = false;
          setError(result.error ?? t('messages.startFailed'));
        } catch {
          setGroupNeedsReview(true);
          setError(t('messages.groupCreationUnconfirmed'));
        }
      });
      return;
    }

    startTransition(async () => {
      // Direct open is idempotent and still uses its existing redirect.
      const result = await openDirect(only.userId, viewerId);
      if (result.code === 'DRAFT_SCOPE_CHANGED') {
        onScopeChanged();
        return;
      }
      setError(result.error ?? t('messages.startFailed'));
    });
  }

  if (confirmedPath) {
    return (
      <a href={confirmedPath} className="nx-btn-primary">
        {t('common.continue')}
      </a>
    );
  }

  /** The primary button's label, which names the person for the one-to-one case. */
  const primaryLabel = (() => {
    if (isPending) {
      return t('messages.starting');
    }
    if (isGroup) {
      return t('messages.createGroup');
    }
    const [only] = selected;
    return only
      ? t('messages.messageTo', { name: only.displayName ?? `@${only.handle}` })
      : t('messages.messageAction');
  })();

  return (
    <div className="space-y-16">
      {selected.length > 0 ? (
        <div className="nx-card space-y-12 p-12">
          <div>
            <h2 className="text-sm font-semibold text-text">
              {isGroup
                ? t('messages.newGroupCount', { count: selected.length })
                : t('messages.directConversation')}
            </h2>
            <p className="mt-2 text-xs text-text-muted">
              {isGroup ? t('messages.newGroupHint') : t('messages.directHint')}
            </p>
          </div>

          {/*
            The selection, each chip removable. A list rather than plain text so a screen reader gets the
            count, and each remove button names the person — "Remove" alone in a row of five is
            ambiguous about which one it removes.
          */}
          <ul className="flex flex-wrap gap-6">
            {selected.map((entry) => (
              <li key={entry.userId}>
                <button
                  type="button"
                  onClick={() => toggle(entry)}
                  disabled={isPending || groupNeedsReview}
                  className="nx-focusable inline-flex items-center gap-4 rounded-full bg-accent-subtle px-8 py-4 text-xs font-medium text-accent-text hover:bg-surface-hover"
                >
                  <span>{entry.displayName ?? `@${entry.handle}`}</span>
                  <span aria-hidden="true">×</span>
                  <span className="sr-only">
                    {t('messages.removeFromSelection', {
                      name: entry.displayName ?? `@${entry.handle}`,
                    })}
                  </span>
                </button>
              </li>
            ))}
          </ul>

          {isGroup ? (
            <div>
              <label htmlFor="group-title" className="nx-label">
                {t('messages.groupName')}
              </label>
              <input
                id="group-title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                disabled={isPending || groupNeedsReview}
                maxLength={120}
                placeholder={t('messages.groupNamePlaceholder')}
                aria-describedby="group-title-hint"
                className="nx-input"
              />
              <p id="group-title-hint" className="mt-4 text-2xs text-text-subtle">
                {t('messages.groupNameHintNew')}
              </p>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-8">
            <button
              type="button"
              onClick={start}
              disabled={isPending || groupNeedsReview || (isGroup && title.trim() === '')}
              className="nx-btn-primary"
            >
              {primaryLabel}
            </button>
            <button
              type="button"
              onClick={() => {
                setSelected([]);
                setTitle('');
                setError(null);
              }}
              disabled={isPending || groupNeedsReview}
              className="nx-btn-ghost"
            >
              {t('messages.clear')}
            </button>
          </div>

          {/*
            Stated up front rather than only after a refusal. Somebody choosing eight people for a group
            deserves to know in advance that not all of them will necessarily be added, and why — the
            server returns a count of omissions and never names them, so this is the only place the
            explanation can live.
          */}
          {isGroup ? (
            <p className="text-2xs text-text-subtle">{t('messages.groupOmissionNote')}</p>
          ) : null}

          {groupNeedsReview ? (
            <a href={inboxPath} className="nx-btn-secondary">
              {t('messages.reviewInbox')}
            </a>
          ) : null}

          {error ? (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}

      {candidates.length > 0 ? (
        <ul className="nx-card divide-y divide-border">
          {candidates.map((candidate) => {
            const isSelected = selected.some((entry) => entry.userId === candidate.userId);
            const name = candidate.displayName ?? candidate.handle;

            return (
              <li key={candidate.userId}>
                {/*
                A checkbox, not a button, because this is a multi-selectable set and that is what the
                role communicates: a screen reader announces "checked"/"not checked" and the count, which
                a styled button cannot convey without a pile of aria attributes that reimplement it.
              */}
                <label className="flex cursor-pointer items-center gap-12 p-12 transition-colors duration-fast hover:bg-surface-hover">
                  <input
                    type="checkbox"
                    checked={isSelected}
                    disabled={isPending || groupNeedsReview}
                    onChange={() => toggle(candidate)}
                    className="nx-focusable size-16 shrink-0 rounded-sm border-border accent-accent"
                  />
                  <Avatar displayName={name} size="md" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-6">
                      <span className="truncate text-sm font-semibold text-text">{name}</span>
                      {candidate.verified ? (
                        <span
                          title={t('common.verified')}
                          className="shrink-0 rounded-full bg-accent px-6 text-2xs font-semibold text-text-on-accent"
                        >
                          <span aria-hidden="true">✓</span>
                          <span className="sr-only">{t('common.verified')}</span>
                        </span>
                      ) : null}
                    </span>
                    <span className="block truncate text-xs text-text-muted">
                      @{candidate.handle}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
