import type { Translator } from '@/i18n/translate';
import { markNotificationRead } from './notification-read-actions';

export function NotificationReadControl({
  notificationId,
  read,
  describedBy,
  tab,
  cursor,
  t,
}: {
  notificationId: string;
  read: boolean;
  describedBy: string;
  tab: string;
  cursor?: string;
  t: Translator;
}) {
  if (read) return null;

  return (
    <div className="mt-4 flex flex-wrap items-center gap-8 text-xs">
      <span className="font-medium text-text">{t('notifications.unreadRow')}</span>
      <form action={markNotificationRead.bind(null, notificationId, tab, cursor)}>
        <button type="submit" aria-describedby={describedBy} className="nx-btn-ghost px-8 text-xs">
          {t('notifications.markRead')}
        </button>
      </form>
    </div>
  );
}
