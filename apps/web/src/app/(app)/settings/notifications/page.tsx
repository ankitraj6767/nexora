import Link from 'next/link';
import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { getViewer } from '@/lib/viewer';
import { currentPasskeyBinding } from '../security/passkey-session';
import { ApiError } from '@/lib/api';
import { readNotificationPreferences } from './notification-read';
import type { NotificationPreferencesView } from './notification-actions';
import { PreferencesForm } from './PreferencesForm';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('notificationPrefs.title') };
}

export default async function NotificationSettingsPage() {
  const [t, viewer] = await Promise.all([getT(), getViewer().catch(() => null)]);
  const userId =
    viewer?.kind === 'signed-in' && viewer.me.isSelf === true ? viewer.me.userId : undefined;
  const binding = typeof userId === 'string' ? await currentPasskeyBinding(userId) : null;
  let view: NotificationPreferencesView | null = null;
  let error: string | null = null;
  try {
    view = userId && binding ? await readNotificationPreferences() : null;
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

      {error || !view || !userId || !binding ? (
        <div role="alert" className="nx-card p-24">
          <p className="text-sm text-text">{error ?? t('notificationPrefs.loadError')}</p>
          <Link href="/settings/notifications" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : (
        <PreferencesForm
          key={userId + ':' + binding}
          initial={view}
          userId={userId}
          binding={binding}
        />
      )}
    </div>
  );
}
