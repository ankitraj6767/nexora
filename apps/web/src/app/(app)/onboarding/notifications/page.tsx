import Link from 'next/link';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import { getT } from '@/i18n/server';
import { OnboardingShell, nextStep } from '../OnboardingShell';
import type { NotificationPreferencesView } from '../../settings/notifications/notification-actions';
import { PreferencesForm } from '../../settings/notifications/PreferencesForm';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('onboarding.notificationsTitle') };
}

/**
 * The notifications step: the settings screen's own form (`PreferencesForm`, which saves each toggle as it
 * changes through `PATCH /users/me/notification-preferences`), so there is one implementation of what a
 * category means and which channels exist.
 */
export default async function OnboardingNotifications() {
  const t = await getT();
  const view = await api<NotificationPreferencesView>(
    '/api/v1/users/me/notification-preferences',
  ).catch(() => null);
  return (
    <OnboardingShell
      step="notifications"
      title={t('onboarding.notificationsTitle')}
      description={t('onboarding.notificationsLead')}
    >
      {view ? (
        <PreferencesForm initial={view} />
      ) : (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-sm text-text">{t('onboarding.notificationsError')}</p>
          <Link href="/onboarding/notifications" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      )}
      <div className="flex justify-end">
        <Link href={nextStep('notifications')} className="nx-btn-primary">
          {t('common.continue')}
        </Link>
      </div>
    </OnboardingShell>
  );
}
