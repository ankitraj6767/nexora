import Link from 'next/link';
import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { ApiError } from '@/lib/api';
import { readNotificationPreferences } from './notification-read';
import type { NotificationPreferencesView } from './notification-actions';
import { PreferencesForm } from './PreferencesForm';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('notificationPrefs.title') };
}

export default async function NotificationSettingsPage() {
  const t = await getT();
  let view: NotificationPreferencesView | null = null;
  let error: string | null = null;
  try {
    view = await readNotificationPreferences();
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : t('notificationPrefs.loadError');
  }

  return (
    <div className="space-y-24">
      <div>
        <Link
          href="/settings"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>
          {t('settings.back')}
        </Link>
        <h1 className="mt-4 text-xl">{t('settings.notifications')}</h1>
        <p className="mt-4 text-sm text-text-muted">{t('notificationPrefs.lead')}</p>
      </div>

      {error || !view ? (
        <div role="alert" className="nx-card p-24">
          <p className="text-sm text-text">{error ?? t('notificationPrefs.loadError')}</p>
          <Link href="/settings/notifications" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : (
        <PreferencesForm initial={view} />
      )}
    </div>
  );
}
