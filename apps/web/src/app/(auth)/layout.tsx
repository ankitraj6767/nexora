import Link from 'next/link';
import type { Metadata } from 'next';
import { brand } from '@nexora/design-tokens';
import { getLocaleInfo } from '@/i18n/server';
import { LanguageSwitcher } from '../_shell/LanguageSwitcher';

export const metadata: Metadata = {
  // Sign-in and registration pages have no reason to be in an index, and a `noindex` here keeps
  // them out of results where they would compete with the real landing page.
  robots: { index: false, follow: false },
};

/**
 * Centred single-column shell for the auth screens.
 *
 * Deliberately not a split-screen with a marketing panel: at 360px that panel is either hidden
 * (wasted work) or squashed above the form (pushing the actual task below the fold). The task here
 * is entering two fields, and the layout should get out of the way.
 */
export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const locale = await getLocaleInfo();
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-background px-16 py-32">
      {/*
        tabIndex={-1} makes this a valid skip-link destination. Without it a <main> is not focusable,
        so following the skip link scrolls the page but leaves focus on <body> — a screen-reader user
        ends up exactly where they started, which defeats the control entirely. -1 keeps it out of
        the tab order while still allowing programmatic focus.
      */}
      <main id="main" tabIndex={-1} className="w-full max-w-[400px]">
        <div className="mb-32 text-center">
          <Link
            href="/"
            className="nx-focusable inline-block rounded-md text-2xl font-bold text-text"
          >
            {brand.name}
          </Link>
          <p className="mt-4 text-sm text-text-muted">{brand.tagline}</p>
        </div>

        <div className="nx-card p-24">{children}</div>
        {/* A reader who cannot yet sign in can still choose the language they sign in in. */}
        <div className="mt-16 flex justify-center">
          <LanguageSwitcher current={locale.requested} />
        </div>
      </main>
    </div>
  );
}
