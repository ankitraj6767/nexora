import type { Metadata, Viewport } from 'next';
import { brand } from '@nexora/design-tokens';
import { cookies, headers } from 'next/headers';
import { THEME_COOKIE, dataTheme } from '@/lib/theme';
import { accessibilityAttributes, readAccessibility } from '@/lib/accessibility';
import {
  DATA_SAVER_COOKIE,
  dataSaverActive,
  readDataSaver,
  saveDataRequested,
} from '@/lib/data-saver';
import { readAnalyticsConsent } from '@/lib/analytics/consent';
import { AnalyticsProvider } from './_analytics/AnalyticsProvider';
import { DataSaverProvider } from './_data-saver/DataSaverProvider';
import { siteUrl } from '@/lib/seo';
import { getFormatLocale, getLocaleInfo, getMessages, getT } from '@/i18n/server';
import { I18nProvider } from '@/i18n/client';
import './globals.css';

/**
 * The product name comes from the token package, never a literal. Brief §2: one place to change
 * branding, so a rename does not leave residue in the least-visited screens.
 *
 * `metadataBase` makes every relative canonical and OpenGraph URL absolute. It comes from
 * `NEXT_PUBLIC_SITE_URL` (see `lib/seo.ts`) because a crawler needs the public origin, which the server
 * cannot infer from a request that may have arrived through a proxy.
 */
export const metadata: Metadata = {
  metadataBase: siteUrl(),
  title: {
    default: brand.name,
    template: `%s ${brand.titleSeparator} ${brand.name}`,
  },
  description: brand.tagline,
  applicationName: brand.name,
  // Public profiles and posts are indexable; every authenticated surface sets `noindex` in its own
  // metadata. Defaulting to indexable and opting out per page is the wrong way round for a social
  // product, so the authenticated layout segment overrides this rather than relying on it.
  robots: { index: true, follow: true },
  openGraph: { siteName: brand.name, type: 'website' },
  twitter: { card: 'summary' },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Zoom is not disabled. `maximum-scale=1` is a common default in mobile-first templates and it
  // breaks pinch-zoom for low-vision users, which is a WCAG 1.4.4 failure.
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#F8F9FB' },
    { media: '(prefers-color-scheme: dark)', color: '#0E1118' },
  ],
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Server-side, so the chosen theme is in the first byte of HTML and there is no flash of the wrong one.
  // Absent means "follow the system", which the tokens' prefers-color-scheme rule handles on its own.
  // The accessibility attributes work the same way — see `lib/accessibility.ts`.
  const [jar, incoming] = await Promise.all([cookies(), headers()]);
  const theme = dataTheme(jar.get(THEME_COOKIE)?.value);
  const a11y = accessibilityAttributes(readAccessibility((name) => jar.get(name)?.value));
  // Data saver follows the same per-device pattern; under "system" the browser's `Save-Data` header decides at
  // render time, so the first HTML already asks for the small images. See `lib/data-saver.ts`.
  const dataSaver = readDataSaver(jar.get(DATA_SAVER_COOKIE)?.value);
  const dataSaverOnServer = dataSaverActive(
    dataSaver,
    saveDataRequested(incoming.get('save-data')),
  );

  // `lang` is the catalogue actually rendered and `dir` follows the language the reader asked for; the
  // reasoning for splitting them is in `i18n/config.ts`. The analytics consent reading is the viewer's own
  // privacy setting, handed to the browser queue (`lib/analytics/consent.ts`).
  const [locale, messages, t, formatLocale, analytics] = await Promise.all([
    getLocaleInfo(),
    getMessages(),
    getT(),
    getFormatLocale(),
    readAnalyticsConsent(),
  ]);

  return (
    <html lang={locale.ui} dir={locale.dir} data-theme={theme} {...a11y} suppressHydrationWarning>
      <body>
        {/*
          A skip link is the first focusable element on every page. Without it a keyboard user tabs
          through the whole navigation rail on every single navigation.
        */}
        <a href="#main" className="nx-skip-link">
          {t('common.skipToContent')}
        </a>
        <I18nProvider
          locale={locale.ui}
          formatLocale={formatLocale}
          dir={locale.dir}
          messages={messages}
        >
          <AnalyticsProvider
            consent={analytics.consent}
            minor={analytics.minor}
            signedIn={analytics.signedIn}
            scope={analytics.scope}
            appVersion={process.env.NEXT_PUBLIC_APP_VERSION ?? '0.1.0'}
            locale={formatLocale}
          >
            <DataSaverProvider choice={dataSaver} serverActive={dataSaverOnServer}>
              {children}
            </DataSaverProvider>
          </AnalyticsProvider>
        </I18nProvider>
      </body>
    </html>
  );
}
