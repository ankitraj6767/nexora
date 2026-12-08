'use client';

import { useRef, useState, useTransition } from 'react';
import {
  setCategoryChannels,
  type CategoryPreference,
  type NotificationPreferencesView,
} from './notification-actions';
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
 * Optimistic, because a preference toggle is the kind of safe, reversible change brief §81 allows — and
 * rolled back with the reason if the server refuses. Push and email switches are rendered disabled while no
 * provider exists, so nobody relies on one for something they care about.
 */
export function PreferencesForm({ initial }: { initial: NotificationPreferencesView }) {
  const t = useT();
  const [view, setView] = useState(initial);
  const rows = view.categories;
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const saving = useRef(false);

  const available: Record<Channel, boolean> = {
    inApp: true,
    push: view.pushAvailable,
    email: view.emailAvailable,
  };

  const toggle = (category: string, channel: Channel) => {
    if (pending || saving.current || !available[channel]) return;
    const before = rows.find((row) => row.category === category);
    if (!before) return;

    const after = { ...before, [channel]: !before[channel] };
    const replaceCategory = (value: CategoryPreference) => {
      setView((current) => ({
        ...current,
        categories: current.categories.map((row) => (row.category === category ? value : row)),
      }));
    };
    const restore = (message: string) => {
      replaceCategory(before);
      setError(message);
    };
    saving.current = true;
    replaceCategory(after);
    setError(null);
    setSaved(null);

    startTransition(async () => {
      try {
        const result = await setCategoryChannels(category, after);
        if (!result.ok) {
          restore(result.error ?? t('notificationPrefs.saveFailed'));
          return;
        }
        const confirmed = result.view?.categories.find((row) => row.category === category);
        const returnedCategories = new Set(result.view?.categories.map((row) => row.category));
        if (
          !result.view ||
          !confirmed ||
          !rows.every((row) => returnedCategories.has(row.category))
        ) {
          restore(t('notificationPrefs.saveUnconfirmed'));
          return;
        }
        // The same existing PATCH returns the full current projection, including changes to other
        // categories. Keeping the optimistic rows could later overwrite somebody's earlier opt-out.
        setView(result.view);
        if (confirmed[channel] !== after[channel]) {
          setError(t('notificationPrefs.saveUnconfirmed'));
          return;
        }
        setSaved(t('notificationPrefs.savedOne', { label: describe(category, t).label }));
      } catch {
        restore(t('notificationPrefs.saveUnconfirmed'));
      } finally {
        saving.current = false;
      }
    });
  };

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
                          disabled={!available[channel.key] || pending}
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
