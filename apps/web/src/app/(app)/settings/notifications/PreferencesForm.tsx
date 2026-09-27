'use client';

import { useState, useTransition } from 'react';
import {
  setCategoryChannels,
  type CategoryPreference,
  type NotificationPreferencesView,
} from './notification-actions';

/** What each category means to a person. Anything unlisted falls back to a readable form of its name. */
const LABELS: Record<string, { label: string; group: string }> = {
  FOLLOW: { label: 'New followers', group: 'People' },
  FOLLOW_REQUEST: { label: 'Follow requests', group: 'People' },
  FRIEND_REQUEST: { label: 'Friend requests', group: 'People' },
  FRIEND_ACCEPTED: { label: 'Accepted friend requests', group: 'People' },
  REACTION: { label: 'Reactions to your posts', group: 'Your posts' },
  COMMENT: { label: 'Comments on your posts', group: 'Your posts' },
  REPLY: { label: 'Replies to your comments', group: 'Your posts' },
  MENTION: { label: 'Mentions and tags', group: 'Your posts' },
  MESSAGE: { label: 'New messages', group: 'Messages' },
  MESSAGE_REQUEST_ACCEPTED: { label: 'Accepted message requests', group: 'Messages' },
  COMMUNITY_INVITE: { label: 'Community invitations', group: 'Communities and events' },
  COMMUNITY_JOIN_REQUEST: {
    label: 'Requests to join communities you run',
    group: 'Communities and events',
  },
  EVENT_INVITE: { label: 'Event invitations', group: 'Communities and events' },
  EVENT_REMINDER: { label: 'Event reminders', group: 'Communities and events' },
  PAGE_ACTIVITY: { label: 'Activity on pages you manage', group: 'Pages and creators' },
  CREATOR_UPDATE: { label: 'Updates from creators you follow', group: 'Pages and creators' },
};

function describe(category: string) {
  return (
    LABELS[category] ?? {
      label: category.charAt(0) + category.slice(1).toLowerCase().replace(/_/g, ' '),
      group: 'Other',
    }
  );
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
  const [rows, setRows] = useState<CategoryPreference[]>(initial.categories);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const available: Record<Channel, boolean> = {
    inApp: true,
    push: initial.pushAvailable,
    email: initial.emailAvailable,
  };

  const toggle = (category: string, channel: Channel) => {
    const before = rows.find((row) => row.category === category);
    if (!before) {
      return;
    }
    const after = { ...before, [channel]: !before[channel] };
    setRows((current) => current.map((row) => (row.category === category ? after : row)));
    setError(null);
    setSaved(null);

    startTransition(async () => {
      const result = await setCategoryChannels(category, after);
      if (!result.ok) {
        setRows((current) => current.map((row) => (row.category === category ? before : row)));
        setError(result.error ?? 'We could not save that change.');
        return;
      }
      setSaved(`${describe(category).label}: saved.`);
    });
  };

  const groups = new Map<string, CategoryPreference[]>();
  for (const row of rows) {
    const { group } = describe(row.category);
    groups.set(group, [...(groups.get(group) ?? []), row]);
  }

  const channels: { key: Channel; label: string }[] = [
    { key: 'inApp', label: 'In app' },
    { key: 'push', label: 'Push' },
    { key: 'email', label: 'Email' },
  ];

  return (
    <div className="space-y-24">
      {!initial.pushAvailable || !initial.emailAvailable ? (
        <p className="nx-card p-12 text-xs text-text-muted">
          {!initial.pushAvailable && !initial.emailAvailable
            ? 'Push and email notifications are not available yet, so only in-app notifications can be changed.'
            : !initial.pushAvailable
              ? 'Push notifications are not available yet.'
              : 'Email notifications are not available yet.'}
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
        <section key={group} aria-label={group} className="nx-card overflow-hidden">
          <table className="w-full text-sm">
            <caption className="px-16 pt-16 text-start text-base font-semibold">{group}</caption>
            <thead>
              <tr className="text-xs text-text-muted">
                <th scope="col" className="px-16 py-8 text-start font-normal">
                  <span className="sr-only">Notification</span>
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
                const { label } = describe(row.category);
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
                          aria-label={`${label} — ${channel.label}`}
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

      <p className="text-xs text-text-subtle">
        Security alerts and notices about your account can’t be turned off. They are how you would
        find out that somebody else changed your password.
      </p>
    </div>
  );
}
