import Link from 'next/link';
import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { api, ApiError } from '@/lib/api';
import { getViewer } from '@/lib/viewer';
import { PrivacyForm } from './PrivacyForm';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('settings.privacy') };
}

/** `GET /api/v1/privacy/settings` — `PrivacyController.SettingsResponse`. */
interface SettingValue {
  key: string;
  kind: 'LEVEL' | 'AUDIENCE' | 'BOOLEAN';
  value: string;
  /** What this setting would be if never chosen, so "reset to default" is possible. */
  defaultValue: string;
  /** False when the value is following the live default rather than a choice. */
  explicit: boolean;
}

interface SettingsResponse {
  settings: SettingValue[];
  /** True when minor defaults apply, so the screen can explain why some values start tighter. */
  minor: boolean;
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
  let settings: SettingsResponse | null = null;
  let error: string | null = null;

  if (viewer.kind === 'signed-in') {
    try {
      settings = await api<SettingsResponse>('/api/v1/privacy/settings');
    } catch (caught) {
      error = caught instanceof ApiError ? caught.message : t('privacySettings.loadError');
    }
  }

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

      {settings && viewer.kind === 'signed-in' ? (
        <>
          {settings.minor ? (
            <p className="nx-card p-16 text-sm text-text-muted">{t('privacySettings.minor')}</p>
          ) : null}

          <PrivacyForm key={viewer.me.userId} settings={settings.settings} minor={settings.minor} />
        </>
      ) : null}
    </div>
  );
}
