'use client';

import { useRef, useState, useTransition, type KeyboardEvent } from 'react';
import { useRouter } from 'next/navigation';
import { leaveConversation, setMuted, setNotificationLevel } from '../../messaging-actions';
import { absoluteTime } from '@/lib/format';
import { useT } from '@/i18n/client';
import { GroupReceiptLink } from './GroupReceiptLink';
import type { MessageKey } from '@/i18n/translate';

const LEVELS: readonly {
  value: 'ALL' | 'MENTIONS' | 'NONE';
  label: MessageKey;
  hint: MessageKey;
}[] = [
  { value: 'ALL', label: 'messages.levelAll', hint: 'messages.levelAllHint' },
  { value: 'MENTIONS', label: 'messages.levelMentions', hint: 'messages.levelMentionsHint' },
  { value: 'NONE', label: 'messages.levelNone', hint: 'messages.levelNoneHint' },
];

/**
 * Per-member settings: mute, notification level, leave.
 *
 * <h2>These are yours alone</h2>
 * Every control here is scoped to the caller's own participant row. Muting does not mute the
 * conversation for anybody else, and nobody else can tell that you have. Worth saying in the UI, because
 * "mute" in some products means "silence this for everyone" and getting that wrong would be a socially
 * expensive mistake.
 *
 * <h2>Leaving is worded differently for a group you administer</h2>
 * When the last admin leaves a group, the server promotes the longest-standing remaining member — because
 * a group with no admin cannot add anybody, be renamed, or remove a bad actor. That is a real consequence
 * of the button and it is stated rather than left as a surprise.
 *
 * On a direct conversation, leaving means "remove this from my inbox" rather than anything about the other
 * person, so the copy says that instead.
 */
export function ConversationSettings({
  conversationId,
  muted,
  mutedUntil,
  notificationLevel,
  isGroup,
  isAdmin,
  otherCount,
}: {
  conversationId: string;
  muted: boolean;
  mutedUntil?: string;
  notificationLevel: 'ALL' | 'MENTIONS' | 'NONE';
  isGroup: boolean;
  isAdmin: boolean;
  /** Used only to word the "last admin" warning honestly. */
  otherCount: number;
}) {
  const t = useT();
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();
  const levelInFlight = useRef(false);
  const leaveStarted = useRef(false);
  const [leaveDecision, setLeaveDecision] = useState<'confirmed' | 'unknown' | null>(null);
  const inboxHref = '/messages';

  function run(action: () => Promise<{ ok: boolean; error?: string }>) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (result.ok) {
        router.refresh();
      } else {
        setError(result.error ?? t('messages.actionFailed'));
      }
    });
  }

  function leave() {
    if (leaveStarted.current || isPending) return;
    leaveStarted.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result = await leaveConversation(conversationId);
        if (result.ok) {
          setLeaveDecision('confirmed');
          return;
        }
        if (result.code === 'GROUP_MUTATION_UNCONFIRMED') {
          setLeaveDecision('unknown');
          return;
        }
        leaveStarted.current = false;
        setError(result.error ?? t('messages.actionFailed'));
      } catch {
        setLeaveDecision('unknown');
      }
    });
  }

  function chooseLevel(level: (typeof LEVELS)[number]['value']) {
    if (isPending || levelInFlight.current || level === notificationLevel) return;
    // Pointer and keyboard handlers can both fire before the pending state renders.
    levelInFlight.current = true;
    run(async () => {
      try {
        return await setNotificationLevel(conversationId, level);
      } finally {
        levelInFlight.current = false;
      }
    });
  }

  function onLevelKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const delta =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? -1
          : 0;
    if (delta === 0) return;

    event.preventDefault();
    if (event.repeat || isPending || levelInFlight.current) return;
    const next = (index + delta + LEVELS.length) % LEVELS.length;
    const target = event.currentTarget
      .closest('[role="radiogroup"]')
      ?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next];
    const option = LEVELS[next];
    if (!target || !option) return;
    target.focus();
    chooseLevel(option.value);
  }

  if (leaveDecision)
    return (
      <section aria-labelledby="settings-heading" className="nx-card space-y-8 p-16">
        <h2 id="settings-heading" className="text-base font-semibold text-text">
          {t('messages.yourSettings')}
        </h2>
        {leaveDecision === 'unknown' ? (
          <p role="alert" className="text-xs text-danger">
            {t('messages.leaveUnconfirmed')}
          </p>
        ) : null}
        <GroupReceiptLink
          href={inboxHref}
          label={t('messages.reviewInbox')}
          auto={leaveDecision === 'confirmed'}
        />
      </section>
    );

  return (
    <section aria-labelledby="settings-heading" className="space-y-16">
      <h2 id="settings-heading" className="text-base font-semibold text-text">
        {t('messages.yourSettings')}
      </h2>

      <div className="nx-card divide-y divide-border">
        {/* ----------------------------------------------------------- mute */}
        <div className="flex items-center gap-12 p-16">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-text">{t('messages.mute')}</p>
            <p className="mt-2 text-xs text-text-muted">
              {t('messages.muteHint')}
              {muted && mutedUntil ? (
                <>
                  {' '}
                  {t('messages.mutedUntilPrefix')}{' '}
                  <time dateTime={mutedUntil} title={absoluteTime(mutedUntil)}>
                    {absoluteTime(mutedUntil)}
                  </time>
                  {t('messages.mutedUntilSuffix')}
                </>
              ) : null}
            </p>
          </div>
          {/*
            A button with aria-pressed rather than a checkbox. The action is a request that can fail, and a
            checkbox that visually toggles before the server agrees would misreport the state. aria-pressed
            gives a screen reader the on/off state without pretending to be a form control.
          */}
          <button
            type="button"
            aria-pressed={muted}
            onClick={() => run(() => setMuted(conversationId, !muted))}
            disabled={isPending}
            className={muted ? 'nx-btn-primary shrink-0' : 'nx-btn-secondary shrink-0'}
          >
            {isPending ? t('common.saving') : muted ? t('messages.muted') : t('messages.mute')}
          </button>
        </div>

        {/* ----------------------------------------------------------- notification level */}
        <div className="space-y-8 p-16">
          <div>
            <p className="text-sm font-medium text-text">{t('messages.notifyAbout')}</p>
            <p className="mt-2 text-xs text-text-muted">
              {isGroup ? t('messages.notifyHintGroup') : t('messages.notifyHintDirect')}
            </p>
          </div>

          {/*
            The group has one tab stop. Arrow keys move focus and request the adjacent option;
            aria-checked stays on the last server-confirmed choice until the page refreshes.
          */}
          <div
            role="radiogroup"
            aria-label={t('messages.notifyLevel')}
            className="flex flex-wrap gap-8"
          >
            {LEVELS.map((option, index) => {
              const isActive = notificationLevel === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={isActive}
                  aria-disabled={isPending}
                  tabIndex={isActive ? 0 : -1}
                  onClick={() => chooseLevel(option.value)}
                  onKeyDown={(event) => onLevelKeyDown(event, index)}
                  className={`nx-focusable flex min-h-tap flex-col items-start rounded-md border px-12 py-8 text-start transition-colors duration-fast ${
                    isActive
                      ? 'border-accent bg-accent-subtle'
                      : 'border-border bg-surface hover:bg-surface-hover'
                  }`}
                >
                  <span className="text-sm font-medium text-text">{t(option.label)}</span>
                  <span className="text-2xs text-text-muted">{t(option.hint)}</span>
                </button>
              );
            })}
          </div>

          {/*
            Honest about an interaction that is easy to misread. MENTIONS is not implemented as a separate
            delivery path in this client, and the server's notification pipeline decides what a level means
            — so rather than describe behaviour this UI cannot verify, it says where the authority is.
          */}
          {notificationLevel === 'MENTIONS' ? (
            <p className="text-2xs text-text-subtle">{t('messages.mentionsNote')}</p>
          ) : null}
        </div>

        {/* ----------------------------------------------------------- leave */}
        <div className="space-y-8 p-16">
          {confirmingLeave ? (
            <div className="space-y-8 rounded-md border border-danger p-12">
              <p className="text-sm text-text">
                {isGroup
                  ? t('messages.leaveGroupConfirm')
                  : t('messages.removeConversationConfirm')}
              </p>
              <p className="text-xs text-text-muted">
                {isGroup ? (
                  <>
                    {t('messages.leaveGroupHint')}
                    {isAdmin && otherCount > 0 ? <> {t('messages.leaveAdminHint')}</> : null}
                  </>
                ) : (
                  <>{t('messages.removeConversationHint')}</>
                )}
              </p>
              <div className="flex flex-wrap items-center gap-8">
                <button
                  type="button"
                  onClick={leave}
                  disabled={isPending}
                  className="nx-btn-danger px-12 text-xs"
                >
                  {isPending
                    ? t('messages.leaving')
                    : isGroup
                      ? t('messages.leaveGroup')
                      : t('common.remove')}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmingLeave(false)}
                  disabled={isPending}
                  className="nx-btn-ghost px-12 text-xs"
                >
                  {t('common.cancel')}
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmingLeave(true)}
              className="nx-focusable rounded-md text-sm font-medium text-danger hover:underline"
            >
              {isGroup ? t('messages.leaveGroup') : t('messages.removeFromInbox')}
            </button>
          )}
        </div>
      </div>

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}
