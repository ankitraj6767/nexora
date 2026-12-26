import Link from 'next/link';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { THEME_COOKIE, isTheme } from '@/lib/theme';
import { getT } from '@/i18n/server';
import { ThemePicker } from './ThemePicker';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('settings.appearance') };
}

export default async function AppearanceSettingsPage() {
  const t = await getT();
  const stored = (await cookies()).get(THEME_COOKIE)?.value;
  const initial = isTheme(stored) ? stored : 'system';

  return (
    <div className="space-y-24">
      <div>
        <Link
          href="/settings"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
            ←
          </span>{' '}
          {t('settings.back')}
        </Link>
        <h1 className="mt-4 text-xl">{t('settings.appearance')}</h1>
        <p className="mt-4 text-sm text-text-muted">{t('settings.appearancePage.lead')}</p>
      </div>
      <ThemePicker initial={initial} />
    </div>
  );
}
