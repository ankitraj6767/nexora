import Link from 'next/link';
import type { Metadata } from 'next';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type { NotificationView } from '@/lib/types';
import { relativeTime, absoluteTime } from '@/lib/format';

export const metadata: Metadata = { title: 'Notifications' };

const TABS = [
  { key: 'all', label: 'All', query: '' },
  { key: 'mentions', label: 'Mentions', query: '&tab=MENTIONS' },
  { key: 'requests', label: 'Requests', query: '&tab=REQUESTS' },
  { key: 'security', label: 'Security', query: '&tab=SECURITY' },
] as const;

/**
 * Human-readable copy per category.
 *
 * The actor is rendered as an id, not a name, because the notification payload carries ids only —
 * deliberately, so a notification row cannot outlive and misreport the content it describes. Proper
 * rendering needs a batch profile lookup, which is a real gap noted below rather than papered over
 * with a fabricated name.
 */
function describe(notification: NotificationView): string {
  switch (notification.category) {
    case 'FOLLOW':
      return 'started following you';
    case 'FOLLOW_REQUEST':
      return 'asked to follow you';
    case 'FRIEND_REQUEST':
      return 'sent you a friend request';
    case 'FRIEND_ACCEPTED':
      return 'accepted your friend request';
    case 'REACTION':
      return 'reacted to your post';
    case 'COMMENT':
      return 'commented on your post';
    case 'REPLY':
      return 'replied to your comment';
    case 'MENTION':
      return 'mentioned you';
    case 'SECURITY_ALERT':
      return 'Security alert';
    case 'ENFORCEMENT_NOTICE':
      return 'Moderation notice';
    default:
      // An unknown category is rendered rather than dropped. The server's category list is allowed
      // to grow ahead of this client, and silently hiding a notification is worse than a generic
      // line the user can still tap.
      return 'New activity';
  }
}

async function markAllRead(): Promise<void> {
  'use server';
  try {
    await api<{ marked: number }>('/api/v1/notifications/read-all', { method: 'POST' });
  } catch {
    // Nothing to recover: the page re-renders and the counts speak for themselves.
  }
  revalidatePath('/notifications');
}

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const { tab } = await searchParams;
  const active = TABS.find((candidate) => candidate.key === tab?.toLowerCase()) ?? TABS[0];

  let notifications: NotificationView[] = [];
  let unread = 0;
  let error: string | null = null;

  try {
    // Two calls rather than one, because the badge count is a separate endpoint backed by a partial
    // index — it stays cheap as read history grows, which a client-side count over the page would
    // not.
    [notifications, unread] = await Promise.all([
      api<NotificationView[]>(`/api/v1/notifications?limit=30${active.query}`),
      api<{ unread: number }>('/api/v1/notifications/unread-count').then((r) => r.unread),
    ]);
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : 'We could not load your notifications.';
  }

  return (
    <div className="space-y-16">
      <div className="flex items-center justify-between gap-16">
        <h1 className="text-xl">
          Notifications
          {unread > 0 ? (
            <span className="ml-8 text-sm text-text-muted">{unread} unread</span>
          ) : null}
        </h1>

        {unread > 0 ? (
          <form action={markAllRead}>
            <button type="submit" className="nx-btn-secondary px-12 text-sm">
              Mark all read
            </button>
          </form>
        ) : null}
      </div>

      <nav
        aria-label="Notification categories"
        className="flex gap-4 overflow-x-auto border-b border-border"
      >
        {TABS.map((candidate) => {
          const isActive = candidate.key === active.key;
          return (
            <Link
              key={candidate.key}
              href={
                candidate.key === 'all' ? '/notifications' : `/notifications?tab=${candidate.key}`
              }
              aria-current={isActive ? 'page' : undefined}
              className={`nx-focusable -mb-1 flex min-h-tap shrink-0 items-center rounded-t-md border-b-2 px-16 text-sm font-medium transition-colors duration-fast ${
                isActive
                  ? 'border-accent text-text'
                  : 'border-transparent text-text-muted hover:text-text'
              }`}
            >
              {candidate.label}
            </Link>
          );
        })}
      </nav>

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{error}</p>
          <Link href="/notifications" className="nx-btn-secondary mt-16">
            Try again
          </Link>
        </div>
      ) : null}

      {!error && notifications.length === 0 ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">
            {active.key === 'security' ? 'No security alerts' : 'Nothing here yet'}
          </h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            {active.key === 'security'
              ? 'Sign-ins from new devices and password changes would appear here.'
              : 'When someone reacts, comments, mentions you or sends a request, it shows up here.'}
          </p>
        </div>
      ) : null}

      {notifications.length > 0 ? (
        <ul className="space-y-8">
          {notifications.map((notification) => (
            <li
              key={notification.id}
              className={`nx-card flex items-start gap-12 p-16 ${
                notification.read ? '' : 'border-accent bg-accent-subtle'
              }`}
            >
              <div className="min-w-0 flex-1">
                <p className="text-sm text-text">
                  {notification.actorId ? <span className="font-medium">Someone </span> : null}
                  {describe(notification)}
                </p>
                <time
                  dateTime={notification.createdAt}
                  title={absoluteTime(notification.createdAt)}
                  className="text-xs text-text-muted"
                >
                  {relativeTime(notification.createdAt)}
                </time>
              </div>

              {notification.category === 'ENFORCEMENT_NOTICE' ? (
                <Link href="/settings/standing" className="nx-btn-ghost px-12 text-sm">
                  Review
                </Link>
              ) : notification.category === 'SECURITY_ALERT' ? (
                <Link href="/settings/security/sessions" className="nx-btn-ghost px-12 text-sm">
                  Review
                </Link>
              ) : notification.targetType === 'POST' && notification.targetId ? (
                <Link href={`/p/${notification.targetId}`} className="nx-btn-ghost px-12 text-sm">
                  View
                </Link>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      <p className="pb-32 text-xs text-text-muted">
        Notifications appear in the app only. Push and email are not implemented — there is no
        provider configured, so nothing is sent to a device or an inbox.
      </p>
    </div>
  );
}
