import Link from 'next/link';
import { OnboardingAdvance } from '../OnboardingAdvance';
import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { getViewer } from '@/lib/viewer';
import { currentPasskeyBinding } from '../../settings/security/passkey-session';
import { OnboardingShell } from '../OnboardingShell';
import { readNotificationPreferences } from '../../settings/notifications/notification-read';
import { PreferencesForm } from '../../settings/notifications/PreferencesForm';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('onboarding.notificationsTitle') };
}

/**
 * The notifications step: the settings screen's own form (`PreferencesForm`, which saves each toggle as it
 * changes through the existing preference action), so there is one implementation of what a
 * category means and which channels exist.
 */
export default async function OnboardingNotifications() {
  const [t, viewer] = await Promise.all([getT(), getViewer().catch(() => null)]);
  const userId =
    viewer?.kind === 'signed-in' && viewer.me.isSelf === true ? viewer.me.userId : undefined;
  const binding = typeof userId === 'string' ? await currentPasskeyBinding(userId) : null;
  const view = userId && binding ? await readNotificationPreferences().catch(() => null) : null;
  return (
    <OnboardingShell
      step="notifications"
      title={t('onboarding.notificationsTitle')}
      description={t('onboarding.notificationsLead')}
    >
      {view && userId && binding ? (
        <PreferencesForm
          key={userId + ':' + binding}
          initial={view}
          userId={userId}
          binding={binding}
        />
      ) : (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-sm text-text">{t('onboarding.notificationsError')}</p>
          <Link href="/onboarding/notifications" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      )}
      <div className="flex justify-end">
        <OnboardingAdvance
          step="notifications"
          label={t('common.continue')}
          className="nx-btn-primary"
        />
      </div>
    </OnboardingShell>
  );
}
