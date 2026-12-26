'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import {
  setCategoryChannels,
  setNotificationDelivery,
  type CategoryPreference,
  type NotificationPreferencesView,
} from './notification-actions';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';
import {
  sameChannels,
  previewMode,
  quietHours,
  sameQuiet,
  deliveryMatches,
  type DeliveryChange,
} from './notification-view';
import { useT } from '@/i18n/client';
import type { MessageKey, Translator } from '@/i18n/translate';

/** What each category means to a person. Anything unlisted falls back to a readable form of its name. */
const LABELS: Record<string, { label: MessageKey; group: MessageKey }> = {
  FOLLOW: { label: 'notificationPrefs.category.FOLLOW', group: 'notificationPrefs.group.people' },
  FOLLOW_REQUEST: {
    label: 'notificationPrefs.category.FOLLOW_REQUEST',
    group: 'notificationPrefs.group.people',
  },
  FRIEND_REQUEST: {
    label: 'notificationPrefs.category.FRIEND_REQUEST',
    group: 'notificationPrefs.group.people',
  },
  FRIEND_ACCEPTED: {
    label: 'notificationPrefs.category.FRIEND_ACCEPTED',
    group: 'notificationPrefs.group.people',
  },
  REACTION: {
    label: 'notificationPrefs.category.REACTION',
    group: 'notificationPrefs.group.posts',
  },
  COMMENT: { label: 'notificationPrefs.category.COMMENT', group: 'notificationPrefs.group.posts' },
  REPLY: { label: 'notificationPrefs.category.REPLY', group: 'notificationPrefs.group.posts' },
  MENTION: { label: 'notificationPrefs.category.MENTION', group: 'notificationPrefs.group.posts' },
  MESSAGE: {
    label: 'notificationPrefs.category.MESSAGE',
    group: 'notificationPrefs.group.messages',
  },
  MESSAGE_REQUEST_ACCEPTED: {
    label: 'notificationPrefs.category.MESSAGE_REQUEST_ACCEPTED',
    group: 'notificationPrefs.group.messages',
  },
  COMMUNITY_INVITE: {
    label: 'notificationPrefs.category.COMMUNITY_INVITE',
    group: 'notificationPrefs.group.communities',
  },
  COMMUNITY_JOIN_REQUEST: {
    label: 'notificationPrefs.category.COMMUNITY_JOIN_REQUEST',
    group: 'notificationPrefs.group.communities',
  },
  COMMUNITY_POST_REMOVED: {
    label: 'notificationPrefs.category.COMMUNITY_POST_REMOVED',
    group: 'notificationPrefs.group.communities',
  },
  EVENT_INVITE: {
    label: 'notificationPrefs.category.EVENT_INVITE',
    group: 'notificationPrefs.group.communities',
  },
  EVENT_REMINDER: {
    label: 'notificationPrefs.category.EVENT_REMINDER',
    group: 'notificationPrefs.group.communities',
  },
  EVENT_DISCUSSION: {
    label: 'notificationPrefs.category.EVENT_DISCUSSION',
    group: 'notificationPrefs.group.communities',
  },
  PAGE_ACTIVITY: {
    label: 'notificationPrefs.category.PAGE_ACTIVITY',
    group: 'notificationPrefs.group.pages',
  },
  CREATOR_UPDATE: {
    label: 'notificationPrefs.category.CREATOR_UPDATE',
    group: 'notificationPrefs.group.pages',
  },
  DATA_REQUEST_READY: {
    label: 'notificationPrefs.category.DATA_REQUEST_READY',
    group: 'notificationPrefs.group.account',
  },
  INVITE_ACCEPTED: {
    label: 'notificationPrefs.category.INVITE_ACCEPTED',
    group: 'notificationPrefs.group.people',
  },
};
function describe(category: string, t: Translator): { label: string; group: MessageKey } {
  const known = LABELS[category];
  if (known) {
    return { label: t(known.label), group: known.group };
  }
  return {
    label: category.charAt(0) + category.slice(1).toLowerCase().replace(/_/g, ' '),
    group: 'notificationPrefs.group.misc',
  };
}
type Channel = 'inApp' | 'push' | 'email';

/**
 * One switch per category and channel, saved as it is flipped.
 *
 * Changes are presented only after their exact native receipt and current-owner readback. Push and email switches are rendered disabled while no
 * provider exists, so nobody relies on one for something they care about.
 */
export function PreferencesForm({
  initial,
  userId,
  binding,
}: {
  initial: NotificationPreferencesView;
  userId: string;
  binding: string;
}) {
  const t = useT();
  const [view, setView] = useState(initial);
  const rows = view.categories;
  const [error, setError] = useState<string | null>(null);
  const [retired, setRetired] = useState(false);
  const retiredRef = useRef(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const saving = useRef(false);
  const mounted = useRef(false);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    mounted.current = true;
    setReady(true);
    return () => {
      mounted.current = false;
    };
  }, [userId, binding]);
  const [quietBaseline, setQuietBaseline] = useState(() => quietHours(initial));
  const [quietDraft, setQuietDraft] = useState(() => ({
    start: initial.quietHoursStart ?? 22,
    end: initial.quietHoursEnd ?? 7,
  }));
  const currentQuiet = quietHours(view);
  const quietDirty =
    quietDraft.start !== (quietBaseline.start ?? 22) || quietDraft.end !== (quietBaseline.end ?? 7);
  const present = (next: NotificationPreferencesView, confirmedQuiet = false) => {
    setView(next);
    if (confirmedQuiet || !quietDirty) {
      const fresh = quietHours(next);
      setQuietBaseline(fresh);
      setQuietDraft({ start: fresh.start ?? 22, end: fresh.end ?? 7 });
    }
  };
  const retire = () => {
    retiredRef.current = true;
    setRetired(true);
    setError(t('notificationPrefs.saveUnconfirmed'));
  };

  const available: Record<Channel, boolean> = {
    inApp: true,
    push: view.pushAvailable,
    email: view.emailAvailable,
  };

  const toggle = (category: string, channel: Channel) => {
    if (!mounted.current || pending || saving.current || retiredRef.current || !available[channel])
      return;
    const before = rows.find((row) => row.category === category);
    if (!before) return;

    const after = { ...before, [channel]: !before[channel] };
    saving.current = true;
    setError(null);
    setSaved(null);

    startTransition(async () => {
      try {
        const result = await setCategoryChannels(userId, binding, category, before, after);
        if (!mounted.current) return;
        if (!result.ok) {
          if (result.code === 'NOTIFICATION_PREFS_REVIEW') retire();
          else setError(result.error ?? t('notificationPrefs.saveFailed'));
          return;
        }
        const confirmed = result.view?.categories.find((row) => row.category === category);
        const returnedCategories = new Set(result.view?.categories.map((row) => row.category));
        if (
          !result.view ||
          !confirmed ||
          !rows.every((row) => returnedCategories.has(row.category)) ||
          !sameChannels(confirmed, after)
        ) {
          retire();
          return;
        }
        const own = await verifyCurrentStepUpScope(userId, binding);
        if (!mounted.current) return;
        if (!own.ok) {
          retire();
          return;
        }
        // The same existing PATCH returns the full current projection, including changes to other
        // categories. Keeping the optimistic rows could later overwrite somebody's earlier opt-out.
        present(result.view);
        setSaved(t('notificationPrefs.savedOne', { label: describe(category, t).label }));
      } catch {
        if (mounted.current) retire();
      } finally {
        saving.current = false;
      }
    });
  };

  const saveDelivery = (change: DeliveryChange) => {
    if (!mounted.current || pending || saving.current || retiredRef.current) return;
    saving.current = true;
    setError(null);
    setSaved(null);
    startTransition(async () => {
      try {
        const result = await setNotificationDelivery(userId, binding, change);
        if (!mounted.current) return;
        if (!result.ok) {
          if (result.code === 'NOTIFICATION_PREFS_REVIEW') retire();
          else setError(result.error ?? t('notificationPrefs.saveFailed'));
          return;
        }
        const returned = new Set(result.view?.categories.map((row) => row.category));
        if (
          !result.view ||
          !deliveryMatches(result.view, change) ||
          !rows.every((row) => returned.has(row.category))
        ) {
          retire();
          return;
        }
        const own = await verifyCurrentStepUpScope(userId, binding);
        if (!mounted.current) return;
        if (!own.ok) {
          retire();
          return;
        }
        present(result.view, change.kind === 'quiet');
        setSaved(t('notificationPrefs.deliverySaved'));
      } catch {
        if (mounted.current) retire();
      } finally {
        saving.current = false;
      }
    });
  };
  const deliveryDisabled = !ready || pending || retired;
  const clockLabel = (hour: number) => String(hour).padStart(2, '0') + ':00';

  const groups = new Map<MessageKey, CategoryPreference[]>();
  for (const row of rows) {
    const { group } = describe(row.category, t);
    groups.set(group, [...(groups.get(group) ?? []), row]);
  }

  const channels: { key: Channel; label: string }[] = [
    { key: 'inApp', label: t('notificationPrefs.channelInApp') },
    { key: 'push', label: t('notificationPrefs.channelPush') },
    { key: 'email', label: t('notificationPrefs.channelEmail') },
  ];

  return (
    <div className="space-y-24">
      {!view.pushAvailable || !view.emailAvailable ? (
        <p className="nx-card p-12 text-xs text-text-muted">
          {!view.pushAvailable && !view.emailAvailable
            ? t('notificationPrefs.noPushNoEmail')
            : !view.pushAvailable
              ? t('notificationPrefs.noPush')
              : t('notificationPrefs.noEmail')}
        </p>
      ) : null}

      <div aria-live="polite" className="min-h-[1.25rem] text-xs">
        {error ? (
          <p role="alert" className="text-danger">
            {error}
          </p>
        ) : saved ? (
          <p className="text-text-muted">{saved}</p>
        ) : null}
      </div>

      {retired ? (
        <button type="button" className="nx-btn-secondary" onClick={() => window.location.reload()}>
          {t('common.retry')}
        </button>
      ) : null}

      <section aria-labelledby="notification-preview" className="nx-card space-y-12 p-16">
        <h2 id="notification-preview" className="text-base font-semibold">
          {t('notificationPrefs.previewTitle')}
        </h2>
        <p className="text-xs text-text-muted">{t('notificationPrefs.previewHelp')}</p>
        <label htmlFor="notification-preview-mode" className="nx-label">
          {t('notificationPrefs.previewLabel')}
        </label>
        <select
          id="notification-preview-mode"
          className="nx-input"
          value={view.previewMode}
          disabled={deliveryDisabled}
          onChange={(event) => {
            const value = event.target.value;
            if (previewMode(value) && value !== view.previewMode)
              saveDelivery({ kind: 'preview', before: view.previewMode, value });
          }}
        >
          <option value="FULL">{t('notificationPrefs.previewFull')}</option>
          <option value="SENDER_ONLY">{t('notificationPrefs.previewSender')}</option>
          <option value="GENERIC">{t('notificationPrefs.previewGeneric')}</option>
        </select>
      </section>
      <section aria-labelledby="notification-quiet" className="nx-card space-y-12 p-16">
        <h2 id="notification-quiet" className="text-base font-semibold">
          {t('notificationPrefs.quietTitle')}
        </h2>
        <p className="text-xs text-text-muted">{t('notificationPrefs.quietHelp')}</p>
        <p className="text-sm text-text">
          {currentQuiet.start === null || currentQuiet.end === null
            ? t('notificationPrefs.quietNotSet')
            : currentQuiet.start === currentQuiet.end
              ? t('notificationPrefs.quietAllDay')
              : t('notificationPrefs.quietActive', {
                  start: clockLabel(currentQuiet.start),
                  end: clockLabel(currentQuiet.end),
                })}
        </p>
        <div className="grid grid-cols-2 gap-12">
          <div>
            <label className="nx-label" htmlFor="notification-quiet-start">
              {t('notificationPrefs.quietStart')}
            </label>
            <select
              id="notification-quiet-start"
              className="nx-input"
              value={quietDraft.start}
              disabled={deliveryDisabled}
              onChange={(event) => {
                if (mounted.current)
                  setQuietDraft((previous) => ({ ...previous, start: Number(event.target.value) }));
              }}
            >
              {Array.from({ length: 24 }, (_, hour) => (
                <option key={hour} value={hour}>
                  {clockLabel(hour)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="nx-label" htmlFor="notification-quiet-end">
              {t('notificationPrefs.quietEnd')}
            </label>
            <select
              id="notification-quiet-end"
              className="nx-input"
              value={quietDraft.end}
              disabled={deliveryDisabled}
              onChange={(event) => {
                if (mounted.current)
                  setQuietDraft((previous) => ({ ...previous, end: Number(event.target.value) }));
              }}
            >
              {Array.from({ length: 24 }, (_, hour) => (
                <option key={hour} value={hour}>
                  {clockLabel(hour)}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="flex flex-wrap gap-8">
          <button
            type="button"
            className="nx-btn-primary"
            disabled={deliveryDisabled || sameQuiet(quietBaseline, quietDraft)}
            onClick={() =>
              saveDelivery({ kind: 'quiet', before: quietBaseline, value: quietDraft })
            }
          >
            {t('notificationPrefs.quietSave')}
          </button>
          {currentQuiet.start !== null ? (
            <button
              type="button"
              className="nx-btn-secondary"
              disabled={deliveryDisabled}
              onClick={() =>
                saveDelivery({
                  kind: 'quiet',
                  before: currentQuiet,
                  value: { start: null, end: null },
                })
              }
            >
              {t('notificationPrefs.quietClear')}
            </button>
          ) : null}
        </div>
      </section>

      {[...groups.entries()].map(([group, items]) => (
        <section key={group} aria-label={t(group)} className="nx-card overflow-hidden">
          <table className="w-full text-sm">
            <caption className="px-16 pt-16 text-start text-base font-semibold">{t(group)}</caption>
            <thead>
              <tr className="text-xs text-text-muted">
                <th scope="col" className="px-16 py-8 text-start font-normal">
                  <span className="sr-only">{t('notificationPrefs.notificationColumn')}</span>
                </th>
                {channels.map((channel) => (
                  <th key={channel.key} scope="col" className="w-64 px-8 py-8 font-normal">
                    {channel.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {items.map((row) => {
                const { label } = describe(row.category, t);
                return (
                  <tr key={row.category}>
                    <th scope="row" className="px-16 py-12 text-start font-normal text-text">
                      {label}
                    </th>
                    {channels.map((channel) => (
                      <td key={channel.key} className="px-8 py-12 text-center">
                        <input
                          type="checkbox"
                          className="nx-focusable h-20 w-20 accent-accent"
                          checked={available[channel.key] ? row[channel.key] : false}
                          disabled={!ready || !available[channel.key] || pending || retired}
                          onChange={() => toggle(row.category, channel.key)}
                          aria-label={t('notificationPrefs.cellLabel', {
                            label,
                            channel: channel.label,
                          })}
                        />
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      ))}

      <p className="text-xs text-text-subtle">{t('notificationPrefs.footer')}</p>
    </div>
  );
}
