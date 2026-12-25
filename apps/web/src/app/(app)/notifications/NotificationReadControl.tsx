import type { Translator } from '@/i18n/translate';
import { markNotificationRead } from './notification-read-actions';
import { notificationReadHref } from './paging';
import { NotificationReadSubmit } from './NotificationReadSubmit';

export function NotificationReadControl({
  notificationId,
  read,
  describedBy,
  tab,
  cursor,
  viewerId,
  t,
}: {
  notificationId: string;
  read: boolean;
  describedBy: string;
  tab: string;
  cursor?: string;
  viewerId?: string;
  t: Translator;
}) {
  if (read) return null;
  return (
    <div className="mt-4 flex flex-wrap items-center gap-8 text-xs">
      <span className="font-medium text-text">{t('notifications.unreadRow')}</span>
      {viewerId ? (
        <NotificationReadSubmit
          action={markNotificationRead.bind(null, notificationId, tab, cursor, viewerId)}
          fallback={notificationReadHref(tab, cursor, notificationId, '1')}
          label={t('notifications.markRead')}
          pendingLabel={t('common.saving')}
          describedBy={describedBy}
          className="nx-btn-ghost px-8 text-xs"
        />
      ) : null}
    </div>
  );
}
