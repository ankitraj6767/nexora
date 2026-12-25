'use client';

import { useEffect, useRef, useState, useTransition, type KeyboardEvent } from 'react';
import {
  leaveConversation,
  setMuted,
  setNotificationLevel,
  readConversationSettings,
  type ConversationMuteDuration,
} from '../../messaging-actions';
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

const MUTE_DURATIONS: readonly { value: ConversationMuteDuration; label: MessageKey }[] = [
  { value: 'HOUR', label: 'messages.muteOneHour' },
  { value: 'DAY', label: 'messages.muteOneDay' },
  { value: 'WEEK', label: 'messages.muteOneWeek' },
];
type MuteState = { muted: boolean; mutedUntil: string | null };
type Receipt<T> = { source: string; handoffSource: string; value: T };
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
  viewerId,
  muted,
  mutedUntil,
  notificationLevel,
  isGroup,
  isAdmin,
  otherCount,
}: {
  conversationId: string;
  viewerId: string;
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
  const levelInFlight = useRef(false);
  const muteInFlight = useRef(false);
  const muteVersion = useRef(0);
  const leaveStarted = useRef(false);
  const [leaveDecision, setLeaveDecision] = useState<'confirmed' | 'unknown' | null>(null);
  const [scopeChanged, setScopeChanged] = useState(false);
  const [levelReview, setLevelReview] = useState(false);
  const [muteReview, setMuteReview] = useState(false);
  const [choosingMute, setChoosingMute] = useState(false);
  const [levelReceipt, setLevelReceipt] = useState<Receipt<
    (typeof LEVELS)[number]['value']
  > | null>(null);
  const [muteReceipt, setMuteReceipt] = useState<Receipt<MuteState> | null>(null);
  const inboxHref = '/messages';
  const detailsHref = `/messages/${encodeURIComponent(conversationId)}/details`;
  const levelKey = (value: (typeof LEVELS)[number]['value']) =>
    JSON.stringify([viewerId, conversationId, value]);
  const muteKey = (value: MuteState) =>
    JSON.stringify([viewerId, conversationId, value.muted, value.mutedUntil]);
  const levelSource = levelKey(notificationLevel);
  const serverMute = { muted, mutedUntil: mutedUntil ?? null };
  const muteSource = muteKey(serverMute);
  const currentLevelReceipt =
    levelReceipt &&
    (levelReceipt.source === levelSource || levelReceipt.handoffSource === levelSource)
      ? levelReceipt
      : null;
  const currentMuteReceipt =
    muteReceipt && (muteReceipt.source === muteSource || muteReceipt.handoffSource === muteSource)
      ? muteReceipt
      : null;
  if (levelReceipt && !currentLevelReceipt) setLevelReceipt(null);
  if (muteReceipt && !currentMuteReceipt) setMuteReceipt(null);
  const shownLevel = currentLevelReceipt?.value ?? notificationLevel;
  const shownMute = currentMuteReceipt?.value ?? serverMute;
  const shownMuteKey = muteKey(shownMute);

  // Only a read of the server's current participant projection can confirm expiry. Do not
  // flip a muted flag from a browser's potentially skewed clock or repeat a PATCH.
  useEffect(() => {
    if (
      !shownMute.muted ||
      !shownMute.mutedUntil ||
      isPending ||
      muteReview ||
      scopeChanged ||
      leaveDecision
    )
      return;
    const expiresAt = Date.parse(shownMute.mutedUntil);
    if (!Number.isFinite(expiresAt)) return;
    const version = muteVersion.current;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let skewChecks = 0;
    const stillCurrent = () =>
      !cancelled && muteVersion.current === version && !muteInFlight.current;
    function schedule(delay: number) {
      timer = setTimeout(() => void reconcile(), Math.min(2147483647, Math.max(0, delay)));
    }
    async function reconcile() {
      if (!stillCurrent()) return;
      try {
        const result = await readConversationSettings(conversationId, viewerId);
        if (!stillCurrent()) return;
        if (result.code === 'DRAFT_SCOPE_CHANGED') {
          setScopeChanged(true);
          return;
        }
        if (
          !result.ok ||
          typeof result.muted !== 'boolean' ||
          (result.muted && typeof result.mutedUntil !== 'string')
        ) {
          setMuteReview(true);
          return;
        }
        const value = { muted: result.muted, mutedUntil: result.mutedUntil ?? null };
        setMuteReceipt({ source: muteSource, handoffSource: shownMuteKey, value });
        if (value.muted && value.mutedUntil === shownMute.mutedUntil) {
          const nextDelay = expiresAt - Date.now();
          if (nextDelay > 0) schedule(nextDelay + 250);
          else if (skewChecks++ === 0) schedule(30000);
          else setMuteReview(true);
        }
      } catch {
        if (stillCurrent()) setMuteReview(true);
      }
    }
    schedule(expiresAt - Date.now() + 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    conversationId,
    viewerId,
    muteSource,
    shownMuteKey,
    shownMute.muted,
    shownMute.mutedUntil,
    isPending,
    muteReview,
    scopeChanged,
    leaveDecision,
  ]);

  function chooseMute(duration: ConversationMuteDuration | null) {
    if (isPending || muteInFlight.current || muteReview || scopeChanged) return;
    muteInFlight.current = true;
    muteVersion.current += 1;
    setError(null);
    startTransition(async () => {
      let unknown = false;
      try {
        const result = await setMuted(conversationId, duration, viewerId);
        if (result.code === 'DRAFT_SCOPE_CHANGED') {
          setScopeChanged(true);
          return;
        }
        if (
          result.ok &&
          typeof result.muted === 'boolean' &&
          (duration === null
            ? result.muted === false && result.mutedUntil == null
            : result.muted === true && typeof result.mutedUntil === 'string')
        ) {
          setMuteReceipt({
            source: muteSource,
            handoffSource: shownMuteKey,
            value: { muted: result.muted, mutedUntil: result.mutedUntil ?? null },
          });
          setChoosingMute(false);
          return;
        }
        if (result.ok || result.code === 'CONVERSATION_SETTING_UNCONFIRMED') {
          unknown = true;
          setMuteReview(true);
          setChoosingMute(false);
          return;
        }
        setError(result.error ?? t('messages.actionFailed'));
      } catch {
        unknown = true;
        setMuteReview(true);
        setChoosingMute(false);
      } finally {
        if (!unknown) muteInFlight.current = false;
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
    if (isPending || levelInFlight.current || levelReview || scopeChanged || level === shownLevel)
      return;
    // Pointer and keyboard handlers can both fire before pending renders. Do not replay a doubtful write.
    levelInFlight.current = true;
    setError(null);
    startTransition(async () => {
      let unknown = false;
      try {
        const result = await setNotificationLevel(conversationId, level, viewerId);
        if (result.code === 'DRAFT_SCOPE_CHANGED') {
          setScopeChanged(true);
          return;
        }
        if (result.ok && result.notificationLevel === level) {
          setLevelReceipt({
            source: levelSource,
            handoffSource: levelKey(shownLevel),
            value: level,
          });
          return;
        }
        if (result.ok || result.code === 'CONVERSATION_SETTING_UNCONFIRMED') {
          unknown = true;
          setLevelReview(true);
          return;
        }
        setError(result.error ?? t('messages.actionFailed'));
      } catch {
        unknown = true;
        setLevelReview(true);
      } finally {
        if (!unknown) levelInFlight.current = false;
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
    if (event.repeat || isPending || levelInFlight.current || levelReview || scopeChanged) return;
    const next = (index + delta + LEVELS.length) % LEVELS.length;
    const target = event.currentTarget
      .closest('[role="radiogroup"]')
      ?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next];
    const option = LEVELS[next];
    if (!target || !option) return;
    target.focus();
    chooseLevel(option.value);
  }

  if (scopeChanged)
    return (
      <section aria-labelledby="settings-heading" className="nx-card space-y-8 p-16">
        <h2 id="settings-heading" className="text-base font-semibold text-text">
          {t('messages.yourSettings')}
        </h2>
        <p role="alert" className="text-xs text-danger">
          {t('messages.settingsAccountChanged')}
        </p>
        <GroupReceiptLink
          href={detailsHref}
          label={t('messages.reloadConversationSettings')}
          auto={false}
        />
      </section>
    );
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
        <div className="space-y-8 p-16">
          <div className="flex flex-wrap items-center gap-12">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-text">{t('messages.mute')}</p>
              <p className="mt-2 text-xs text-text-muted">
                {t('messages.muteHint')}
                {shownMute.muted && shownMute.mutedUntil ? (
                  <>
                    {' '}
                    {t('messages.mutedUntilPrefix')}{' '}
                    <time
                      dateTime={shownMute.mutedUntil}
                      title={absoluteTime(shownMute.mutedUntil)}
                    >
                      {absoluteTime(shownMute.mutedUntil)}
                    </time>
                    {t('messages.mutedUntilSuffix')}
                  </>
                ) : null}
              </p>
            </div>
            <button
              type="button"
              aria-pressed={shownMute.muted}
              aria-expanded={shownMute.muted ? undefined : choosingMute}
              onClick={() => (shownMute.muted ? chooseMute(null) : setChoosingMute(!choosingMute))}
              disabled={isPending || muteReview}
              className={shownMute.muted ? 'nx-btn-primary shrink-0' : 'nx-btn-secondary shrink-0'}
            >
              {shownMute.muted ? t('messages.unmuteConversation') : t('messages.mute')}
            </button>
          </div>
          {!shownMute.muted && choosingMute && !muteReview ? (
            <div
              role="group"
              aria-label={t('messages.muteDuration')}
              className="flex flex-wrap gap-8"
            >
              <p className="w-full text-xs text-text-muted">{t('messages.muteDuration')}</p>
              {MUTE_DURATIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  disabled={isPending}
                  onClick={() => chooseMute(option.value)}
                  className="nx-btn-secondary px-12"
                >
                  {t(option.label)}
                </button>
              ))}
            </div>
          ) : null}
          {muteReview ? (
            <div className="space-y-8">
              <p role="alert" className="text-xs text-danger">
                {t('messages.muteUnconfirmed')}
              </p>
              <GroupReceiptLink
                href={detailsHref}
                label={t('messages.reloadConversationSettings')}
                auto={false}
              />
            </div>
          ) : null}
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
              const isActive = shownLevel === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={isActive}
                  aria-disabled={isPending || levelReview}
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
          {shownLevel === 'MENTIONS' ? (
            <p className="text-2xs text-text-subtle">{t('messages.mentionsNote')}</p>
          ) : null}
          {levelReview ? (
            <div className="space-y-8">
              <p role="alert" className="text-xs text-danger">
                {t('messages.levelUnconfirmed')}
              </p>
              <GroupReceiptLink
                href={detailsHref}
                label={t('messages.reloadConversationSettings')}
                auto={false}
              />
            </div>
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
