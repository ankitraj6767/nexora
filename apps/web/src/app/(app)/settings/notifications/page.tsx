import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { NotificationPreferencesView } from './notification-actions';
import { PreferencesForm } from './PreferencesForm';

export const metadata: Metadata = { title: 'Notification settings' };

export default async function NotificationSettingsPage() {
  let view: NotificationPreferencesView | null = null;
  let error: string | null = null;
  try {
    view = await api<NotificationPreferencesView>('/api/v1/users/me/notification-preferences');
  } catch (caught) {
    error =
      caught instanceof ApiError ? caught.message : 'We could not load your notification settings.';
  }

  return (
    <div className="space-y-24">
      <div>
        <Link
          href="/settings"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>Settings
        </Link>
        <h1 className="mt-4 text-xl">Notifications</h1>
        <p className="mt-4 text-sm text-text-muted">Choose what we tell you about, and where.</p>
      </div>

      {error || !view ? (
        <div role="alert" className="nx-card p-24">
          <p className="text-sm text-text">
            {error ?? 'We could not load your notification settings.'}
          </p>
          <Link href="/settings/notifications" className="nx-btn-secondary mt-16">
            Try again
          </Link>
        </div>
      ) : (
        <PreferencesForm initial={view} />
      )}
    </div>
  );
}
