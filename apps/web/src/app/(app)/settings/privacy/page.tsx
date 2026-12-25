import Link from 'next/link';
import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { api, ApiError } from '@/lib/api';
import { getViewer } from '@/lib/viewer';
import { PrivacyForm } from './PrivacyForm';
import { readPrivacyCatalogue, type PrivacyCatalogue } from './privacy-catalogue';
import { currentPasskeyBinding } from '../security/passkey-session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('settings.privacy') };
}

/**
 * Privacy settings — all thirty of them.
 *
 * <h2>The catalogue is read from the server, not hardcoded</h2>
 * The response carries every key with its kind, current value, default and whether it was explicitly
 * chosen. So this screen renders whatever the server defines: adding a setting to `PrivacySetting`
 * makes it appear here with no client change, and an unknown key falls back to a derived label rather
 * than being dropped. A hardcoded list would silently hide new settings — which for privacy controls is
 * the worst possible failure, because the user cannot know the option exists.
 *
 * <h2>Grouping is derived from the key</h2>
 * Keys are namespaced (`privacy.profile.*`, `privacy.messaging.*`), so sections come from the key itself.
 * That keeps grouping automatic for settings this file has never heard of.
 */
export default async function PrivacySettingsPage() {
  const [t, viewer] = await Promise.all([getT(), getViewer()]);
  let settings: PrivacyCatalogue | null = null;
  const userId = viewer.kind === 'signed-in' ? viewer.me.userId : undefined;
  const binding = typeof userId === 'string' ? await currentPasskeyBinding(userId) : null;
  let error: string | null = null;

  if (viewer.kind === 'signed-in' && binding) {
    try {
      const receipt = await api<unknown>('/api/v1/privacy/settings', {
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
        boundedJsonBytes: 262144,
        onHeaders: (headers) => {
          if (headers.has('content-range')) throw Error('Incomplete privacy catalogue');
        },
      });
      settings = readPrivacyCatalogue(receipt);
      if (!settings) error = t('privacySettings.loadError');
    } catch (caught) {
      error = caught instanceof ApiError ? caught.message : t('privacySettings.loadError');
    }
  } else if (viewer.kind === 'signed-in') error = t('privacySettings.loadError');

  return (
    <div className="space-y-16">
      <div>
        <Link
          href="/settings"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>
          {t('settings.back')}
        </Link>
        <h1 className="mt-4 text-xl">{t('settings.privacy')}</h1>
        <p className="mt-4 text-sm text-text-muted">{t('privacySettings.lead')}</p>
      </div>

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{error}</p>
          <Link href="/settings/privacy" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : null}

      {settings && userId && binding ? (
        <>
          {settings.minor ? (
            <p className="nx-card p-16 text-sm text-text-muted">{t('privacySettings.minor')}</p>
          ) : null}

          <PrivacyForm
            key={userId + ':' + binding}
            userId={userId}
            binding={binding}
            settings={settings.settings}
            minor={settings.minor}
          />
        </>
      ) : null}
    </div>
  );
}
