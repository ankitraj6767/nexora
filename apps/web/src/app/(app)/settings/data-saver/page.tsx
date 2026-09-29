import Link from 'next/link';
import type { Metadata } from 'next';
import { cookies, headers } from 'next/headers';
import { DATA_SAVER_COOKIE, readDataSaver, saveDataRequested } from '@/lib/data-saver';
import { getT } from '@/i18n/server';
import { DataSaverForm } from './DataSaverForm';
import { brand } from '@nexora/design-tokens';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('dataSaver.title') };
}

/**
 * Data saver for this device: follow the browser, always on, or always off. See `lib/data-saver.ts` for what it
 * changes and why it is a device setting.
 *
 * The page says whether the browser is currently asking to save data, so "Follow my browser" is not a mystery:
 * somebody on Chrome's Lite mode sees that it is on, and why.
 */
export default async function DataSaverSettingsPage() {
  const [jar, incoming, t] = await Promise.all([cookies(), headers(), getT()]);
  const initial = readDataSaver(jar.get(DATA_SAVER_COOKIE)?.value);
  const browserAsks = saveDataRequested(incoming.get('save-data'));
  return (
    <div className="space-y-24">
      <div>
        <Link
          href="/settings"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          {/* Mirrored in RTL, where "back" points the other way. */}
          <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
            ←
          </span>{' '}
          {t('settings.back')}
        </Link>
        <h1 className="mt-4 text-xl">{t('dataSaver.title')}</h1>
        <p className="mt-4 text-sm text-text-muted">{t('dataSaver.lead', { brand: brand.name })}</p>
      </div>
      <DataSaverForm initial={initial} browserAsks={browserAsks} />
      <section className="nx-card p-16" aria-labelledby="data-saver-effects">
        <h2 id="data-saver-effects" className="text-base font-semibold text-text">
          {t('dataSaver.effectsTitle')}
        </h2>
        <ul className="mt-8 list-disc space-y-4 ps-24 text-sm text-text-muted">
          <li>{t('dataSaver.effectVideo')}</li>
          <li>{t('dataSaver.effectImages')}</li>
          <li>{t('dataSaver.effectPreviews')}</li>
        </ul>
      </section>
    </div>
  );
}
