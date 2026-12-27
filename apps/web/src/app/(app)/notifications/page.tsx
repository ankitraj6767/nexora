import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type {
  EventView,
  NotificationGroupView,
  NotificationView,
  Page,
  PageView,
} from '@/lib/types';
import {
  confirmedEventTarget,
  confirmedPageActivityHref,
  exactGroupActors,
  visibleGroupCount,
  eventDiscussionCopy,
  eventDiscussionHref,
  messageConversationHref,
  storyMentionHref,
} from '@/lib/notification-rows';
import { relativeTime, absoluteTime } from '@/lib/format';
import { hydratePeople, personName } from '@/lib/people';
import { getFormatLocale, getT } from '@/i18n/server';
import type { MessageKey, Translator } from '@/i18n/translate';
import { NotificationClicks } from '@/app/_analytics/TrackEvent';
import { NotificationReadControl } from './NotificationReadControl';
import { RetryNotificationsButton } from './RetryNotificationsButton';
import {
  isNotificationCursor,
  notificationHref,
  notificationReadHref,
  isNotificationId,
} from './paging';
import { markAllNotificationsRead } from './notification-read-actions';
import { NotificationReadSubmit } from './NotificationReadSubmit';
import { getViewer } from '@/lib/viewer';
import { nativeUnreadCount } from '@/lib/notification-unread';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('notifications.title') };
}

const TABS = [
  { key: 'all', label: 'notifications.tabAll', query: '' },
  { key: 'mentions', label: 'notifications.tabMentions', query: '&tab=MENTIONS' },
  { key: 'requests', label: 'notifications.tabRequests', query: '&tab=REQUESTS' },
  { key: 'security', label: 'notifications.tabSecurity', query: '&tab=SECURITY' },
] as const satisfies readonly { key: string; label: MessageKey; query: string }[];

const KNOWN = new Set([
  'FOLLOW',
  'FOLLOW_REQUEST',
  'FRIEND_REQUEST',
  'FRIEND_ACCEPTED',
  'MESSAGE',
  'MESSAGE_REQUEST_ACCEPTED',
  'COMMUNITY_INVITE',
  'COMMUNITY_JOIN_REQUEST',
  'REACTION',
  'COMMENT',
  'REPLY',
  'MENTION',
  'SECURITY_ALERT',
  'ENFORCEMENT_NOTICE',
  'DATA_REQUEST_READY',
  'INVITE_ACCEPTED',
  'EVENT_INVITE',
  'EVENT_REMINDER',
  'PAGE_ACTIVITY',
  'CREATOR_UPDATE',
  'EVENT_DISCUSSION',
  'COMMUNITY_POST_REMOVED',
]);

/**
 * Read exact targets and group samples through the existing viewer-gated API. Decorations fail closed:
 * an unavailable target offers no new direct link, and an incomplete sample cannot supply group counts.
 */
async function hydrateNotificationDetails(notifications: NotificationView[]) {
  const eventIds = Array.from(
    new Set(
      notifications
        .filter(
          (row) =>
            row.targetType === 'EVENT' &&
            ['EVENT_DISCUSSION', 'EVENT_INVITE', 'EVENT_REMINDER'].includes(row.category),
        )
        .map((row) => row.targetId)
        .filter(isNotificationId),
    ),
  );
  const pageIds = Array.from(
    new Set(
      notifications
        .filter((row) => row.category === 'PAGE_ACTIVITY' && row.targetType === 'PAGE')
        .map((row) => row.targetId)
        .filter(isNotificationId),
    ),
  );
  const groupIds = Array.from(
    new Set(
      notifications
        .filter(
          (row) =>
            (row.category === 'REACTION' && row.targetType === 'POST') ||
            row.category === 'EVENT_DISCUSSION',
        )
        .map((row) => row.groupId)
        .filter(isNotificationId),
    ),
  );
  const [events, pages, groups] = await Promise.all([
    Promise.all(
      eventIds.map(
        async (id) =>
          [id, await api<EventView>(`/api/v1/events/${id}`).catch(() => undefined)] as const,
      ),
    ),
    Promise.all(
      pageIds.map(
        async (id) =>
          [id, await api<PageView>(`/api/v1/pages/${id}`).catch(() => undefined)] as const,
      ),
    ),
    Promise.all(
      groupIds.map(
        async (id) =>
          [
            id,
            await api<NotificationGroupView>(`/api/v1/notifications/groups/${id}`).catch(
              () => undefined,
            ),
          ] as const,
      ),
    ),
  ]);
  return { events: new Map(events), pages: new Map(pages), groups: new Map(groups) };
}

/**
 * The profile a person-centred notification points at: the actor's, when hydration could name them.
 *
 * `INVITE_ACCEPTED` carries the new account as both actor and target. There is no profile route by id, so
 * with no visible summary (the account is private to this viewer, or gone) the row simply has no link —
 * the same outcome the privacy gate gives everywhere else.
 */
function ProfileLink({ handle, label }: { handle: string | undefined; label: string }) {
  if (!handle) {
    return null;
  }
  return (
    <Link href={`/u/${encodeURIComponent(handle)}`} className="nx-btn-ghost px-12 text-sm">
      {label}
    </Link>
  );
}

/** The event's discussion section, for an `EVENT_DISCUSSION` row; nothing when the row has no event target. */
function DiscussionLink({ href, label }: { href: string | null; label: string }) {
  if (!href) {
    return null;
  }
  return (
    <Link href={href} className="nx-btn-ghost px-12 text-sm">
      {label}
    </Link>
  );
}

/** Existing destination routes retain their own authorization and view behavior. */
function NotificationTargetLink({
  href,
  label,
  describedBy,
}: {
  href: string | null;
  label: string;
  describedBy: string;
}) {
  if (!href) return null;
  return (
    <Link
      href={href}
      prefetch={false}
      aria-describedby={describedBy}
      className="nx-btn-ghost px-12 text-sm"
    >
      {label}
    </Link>
  );
}

/**
 * One sentence per category, with the actor's name in it.
 *
 * The payload carries an `actorId` and nothing else, deliberately (a stored name would drift). The ids are now
 * hydrated through `/users/summaries`, so a row names the person; "Someone" survives only where it is true —
 * the summary is absent precisely when the account is blocked, private or gone (see `lib/people.ts`).
 *
 * An unknown category is rendered rather than dropped. The server's list is allowed to grow ahead of this
 * client, and silently hiding a notification is worse than a generic line the user can still tap.
 */
function describe(
  t: Translator,
  notification: NotificationView,
  name: string,
  eventTitle: string | undefined,
  groupCount: number | undefined,
): string {
  if (notification.category === 'EVENT_DISCUSSION') {
    const copy = eventDiscussionCopy(name, eventTitle, groupCount);
    return t(copy.key, copy.values);
  }
  if (
    notification.category === 'REACTION' &&
    notification.targetType === 'POST' &&
    groupCount !== undefined &&
    groupCount > 1
  ) {
    return t('notifications.reactionGrouped', { name, count: groupCount - 1 });
  }
  const category = KNOWN.has(notification.category) ? notification.category : 'OTHER';
  return t(`notifications.category.${category}` as MessageKey, { name });
}

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; readError?: string; cursor?: string | string[] }>;
}) {
  const { tab, readError, cursor: rawCursor } = await searchParams;
  const [t, locale, viewer] = await Promise.all([getT(), getFormatLocale(), getViewer()]);
  const viewerId =
    viewer.kind === 'signed-in' && isNotificationId(viewer.me.userId)
      ? viewer.me.userId
      : undefined;
  const active =
    TABS.find((candidate) => typeof tab === 'string' && candidate.key === tab.toLowerCase()) ??
    TABS[0];

  const cursor = isNotificationCursor(rawCursor) ? rawCursor : undefined;
  let notifications: NotificationView[] = [];
  let nextCursor: string | undefined;
  let unread: number | null = null;
  let error: string | null = null;

  try {
    // Two calls rather than one, because the badge count is a separate endpoint backed by a partial
    // index — it stays cheap as read history grows, which a client-side count over the page would
    // not.
    if (rawCursor !== undefined && !cursor) throw new Error('Invalid cursor');
    const pagePromise = api<Page<NotificationView>>(
      `/api/v1/notifications/page?limit=20${active.query}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    ).catch(async (caught: unknown): Promise<Page<NotificationView>> => {
      // Compatibility during a rolling upgrade: never replace an older page with the first page.
      if (!cursor && caught instanceof ApiError && caught.status === 404) {
        return {
          items: await api<NotificationView[]>(`/api/v1/notifications?limit=30${active.query}`),
        };
      }
      throw caught;
    });
    const [page, count] = await Promise.all([
      pagePromise,
      api<unknown>('/api/v1/notifications/unread-count', {
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
      })
        .then(nativeUnreadCount)
        .catch((caught: unknown) => {
          // Preserve only the tray authorised by this same request for a recognised gateway outage.
          // A denial or unknown failure still aborts both projections; null is not a zero count.
          if (caught instanceof ApiError && [502, 503, 504].includes(caught.status)) return null;
          throw caught;
        }),
    ]);
    notifications = page.items;
    unread = count;
    nextCursor = isNotificationCursor(page.nextCursor) ? page.nextCursor : undefined;
  } catch (caught) {
    error =
      rawCursor !== undefined && (!cursor || (caught instanceof ApiError && caught.status === 400))
        ? t('notifications.invalidPage')
        : caught instanceof ApiError
          ? caught.message
          : t('notifications.loadError');
  }
  const loadWarning = error ?? (unread === null ? t('notifications.unreadCountUnavailable') : null);
  // One batched call for every actor on the page; a failure leaves names as "Someone", never the page broken.
  const details = await hydrateNotificationDetails(viewerId ? notifications : []);
  const actors = notifications.flatMap((row) => [
    ...(isNotificationId(row.actorId) ? [row.actorId] : []),
    ...exactGroupActors(row, row.groupId ? details.groups.get(row.groupId) : undefined),
  ]);
  const people = await hydratePeople(viewerId ? actors : []);
  const visibleActors = new Set(
    Array.from(people.entries())
      .filter(
        ([id, person]) =>
          person.userId === id &&
          ((typeof person.displayName === 'string' && person.displayName.trim().length > 0) ||
            (typeof person.handle === 'string' && person.handle.trim().length > 0)),
      )
      .map(([id]) => id),
  );

  return (
    <div className="space-y-16">
      <div className="flex flex-wrap items-center justify-between gap-16">
        <h1 className="text-xl">
          {t('notifications.title')}
          {unread !== null && unread > 0 ? (
            <span className="ms-8 text-sm text-text-muted">
              {t('notifications.unread', { count: unread })}
            </span>
          ) : null}
        </h1>

        {unread !== null && unread > 0 && viewerId ? (
          <NotificationReadSubmit
            action={markAllNotificationsRead.bind(null, active.key, cursor, viewerId)}
            fallback={notificationReadHref(active.key, cursor, undefined, 'all')}
            label={t('notifications.markAllRead')}
            pendingLabel={t('common.saving')}
            className="nx-btn-ghost px-12 text-xs"
          />
        ) : null}
      </div>

      <nav
        aria-label={t('notifications.categoriesLabel')}
        className="flex gap-4 overflow-x-auto border-b border-border"
      >
        {TABS.map((candidate) => {
          const isActive = candidate.key === active.key;
          return (
            // Paging and category changes deliberately do a fresh document read. A concurrent
            // realtime/receipt refresh must not cancel a requested signed-page navigation.
            <a
              key={candidate.key}
              href={notificationHref(candidate.key)}
              aria-current={isActive ? 'page' : undefined}
              className={`nx-focusable -mb-1 flex min-h-tap shrink-0 items-center rounded-t-md border-b-2 px-16 text-sm font-medium transition-colors duration-fast ${
                isActive
                  ? 'border-accent text-text'
                  : 'border-transparent text-text-muted hover:text-text'
              }`}
            >
              {t(candidate.label)}
            </a>
          );
        })}
      </nav>

      {readError === '1' || readError === 'all' ? (
        <p role="alert" className="nx-card p-16 text-sm text-danger">
          {t(
            readError === 'all' ? 'notifications.markAllReadError' : 'notifications.markReadError',
          )}
        </p>
      ) : null}

      {loadWarning ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{loadWarning}</p>
          <RetryNotificationsButton label={t('common.retry')} />
        </div>
      ) : null}

      {!error && notifications.length === 0 ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">
            {cursor || nextCursor
              ? t('notifications.emptyPage')
              : active.key === 'security'
                ? t('notifications.emptySecurity')
                : t('notifications.empty')}
          </h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            {nextCursor
              ? t('notifications.emptyPageContinue')
              : cursor
                ? t('notifications.emptyPageEnd')
                : active.key === 'security'
                  ? t('notifications.emptySecurityBody')
                  : t('notifications.emptyBody')}
          </p>
        </div>
      ) : null}

      {notifications.length > 0 ? (
        <NotificationClicks>
          <ul className="space-y-8">
            {notifications.map((notification) => (
              <li
                key={notification.id}
                data-track-id={notification.id}
                data-track-category={notification.category}
                className={`nx-card flex items-start gap-12 p-16 ${
                  notification.read ? '' : 'border-accent bg-accent-subtle'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <p
                    id={`notification-description-${notification.id}`}
                    className="text-sm text-text"
                  >
                    {describe(
                      t,
                      notification,
                      notification.actorId
                        ? personName(people.get(notification.actorId))
                        : t('common.someone'),
                      notification.targetId &&
                        confirmedEventTarget(
                          notification,
                          details.events.get(notification.targetId),
                        )
                        ? details.events.get(notification.targetId)?.title
                        : undefined,
                      visibleGroupCount(
                        notification,
                        notification.groupId ? details.groups.get(notification.groupId) : undefined,
                        visibleActors,
                      ),
                    )}
                  </p>
                  <time
                    dateTime={notification.createdAt}
                    title={absoluteTime(notification.createdAt, locale)}
                    className="text-xs text-text-muted"
                  >
                    {relativeTime(notification.createdAt, locale)}
                  </time>
                  <NotificationReadControl
                    notificationId={notification.id}
                    read={notification.read}
                    describedBy={`notification-description-${notification.id}`}
                    tab={active.key}
                    cursor={cursor}
                    viewerId={viewerId}
                    t={t}
                  />
                </div>

                {notification.category === 'ENFORCEMENT_NOTICE' ? (
                  <Link href="/settings/standing" className="nx-btn-ghost px-12 text-sm">
                    {t('notifications.review')}
                  </Link>
                ) : notification.category === 'DATA_REQUEST_READY' ? (
                  // Account settings, never the archive: its download link is minted per request after a
                  // password check, so the notification only says where to go.
                  <Link href="/settings/account" className="nx-btn-ghost px-12 text-sm">
                    {t('notifications.openDownload')}
                  </Link>
                ) : notification.category === 'SECURITY_ALERT' ? (
                  <Link href="/settings/security/sessions" className="nx-btn-ghost px-12 text-sm">
                    {t('notifications.review')}
                  </Link>
                ) : notification.category === 'FRIEND_REQUEST' ||
                  notification.category === 'FOLLOW_REQUEST' ? (
                  // The request lives in the current viewer's own tray. Do not derive a profile
                  // route or a mutation from the notification's potentially stale actor/target ids.
                  <NotificationTargetLink
                    href="/requests"
                    label={t('notifications.review')}
                    describedBy={`notification-description-${notification.id}`}
                  />
                ) : notification.category === 'COMMUNITY_INVITE' ? (
                  // Private communities may intentionally 404 before acceptance. The recipient's
                  // own invitations tray is the authorized decision surface, not a guessed slug or ID.
                  <NotificationTargetLink
                    href="/communities/invites"
                    label={t('notifications.review')}
                    describedBy={`notification-description-${notification.id}`}
                  />
                ) : notification.category === 'INVITE_ACCEPTED' ? (
                  <ProfileLink
                    handle={
                      notification.actorId ? people.get(notification.actorId)?.handle : undefined
                    }
                    label={t('notifications.viewProfile')}
                  />
                ) : notification.category === 'MESSAGE' ||
                  notification.category === 'MESSAGE_REQUEST_ACCEPTED' ? (
                  <NotificationTargetLink
                    href={messageConversationHref(notification.targetType, notification.targetId)}
                    label={t('notifications.openConversation')}
                    describedBy={`notification-description-${notification.id}`}
                  />
                ) : notification.category === 'EVENT_DISCUSSION' ? (
                  <DiscussionLink
                    href={
                      notification.targetId &&
                      confirmedEventTarget(notification, details.events.get(notification.targetId))
                        ? eventDiscussionHref(notification.targetType, notification.targetId)
                        : null
                    }
                    label={t('notifications.openDiscussion')}
                  />
                ) : notification.category === 'EVENT_INVITE' ||
                  notification.category === 'EVENT_REMINDER' ? (
                  <NotificationTargetLink
                    href={
                      notification.targetId &&
                      confirmedEventTarget(notification, details.events.get(notification.targetId))
                        ? `/e/${notification.targetId}`
                        : null
                    }
                    label={t('notifications.openEvent')}
                    describedBy={`notification-description-${notification.id}`}
                  />
                ) : notification.category === 'PAGE_ACTIVITY' ? (
                  <NotificationTargetLink
                    href={confirmedPageActivityHref(
                      notification,
                      notification.targetId ? details.pages.get(notification.targetId) : undefined,
                    )}
                    label={t('notifications.openPage')}
                    describedBy={`notification-description-${notification.id}`}
                  />
                ) : notification.targetType === 'STORY' ? (
                  <NotificationTargetLink
                    href={storyMentionHref(
                      notification.category,
                      notification.targetType,
                      notification.targetId,
                    )}
                    label={t('notifications.openStory')}
                    describedBy={`notification-description-${notification.id}`}
                  />
                ) : notification.targetType === 'POST' && notification.targetId ? (
                  <Link href={`/p/${notification.targetId}`} className="nx-btn-ghost px-12 text-sm">
                    {t('notifications.view')}
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        </NotificationClicks>
      ) : null}

      {rawCursor !== undefined || nextCursor ? (
        <nav aria-label={t('notifications.pagination')} className="flex flex-wrap gap-8">
          {rawCursor !== undefined ? (
            <a href={notificationHref(active.key)} className="nx-btn-secondary">
              {t('notifications.latest')}
            </a>
          ) : null}
          {!error && nextCursor ? (
            <a href={notificationHref(active.key, nextCursor)} className="nx-btn-secondary">
              {t('notifications.older')}
            </a>
          ) : null}
        </nav>
      ) : null}

      <p className="pb-32 text-xs text-text-muted">{t('notifications.footer')}</p>
    </div>
  );
}
