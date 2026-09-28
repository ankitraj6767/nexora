import Link from 'next/link';
import { brand } from '@nexora/design-tokens';
import { getLocaleInfo, getT } from '@/i18n/server';
import { LanguageSwitcher } from './LanguageSwitcher';

/**
 * The shell an anonymous reader sees around a public profile, post, page, community or event.
 *
 * <h2>Lighter on purpose (brief §84)</h2>
 * No realtime connection, no navigation rail, no right rail, no notification badge — none of which mean
 * anything without an account, and all of which would ship JavaScript to every crawler and first-time visitor.
 * This component is a Server Component with no client code of its own; the only interactive element is the
 * language form, which is a plain form POST to a Server Action and works before (or without) hydration.
 *
 * The call to action is stated once in the header and once after the content, not interleaved with it. A
 * shared link is somebody's post first and our sign-up page a distant second.
 */
export async function PublicShell({ children }: { children: React.ReactNode }) {
  const [t, locale] = await Promise.all([getT(), getLocaleInfo()]);
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <header className="sticky top-0 z-header h-header border-b border-border bg-surface/95 backdrop-blur">
        <div className="mx-auto flex h-full max-w-content items-center gap-16 px-16">
          <Link href="/" className="nx-focusable rounded-md text-lg font-bold text-text">
            {brand.name}
          </Link>
          <div className="ms-auto flex items-center gap-8">
            <Link href="/login" className="nx-btn-ghost px-12">
              {t('nav.signIn')}
            </Link>
            <Link href="/register" className="nx-btn-primary px-16">
              {t('nav.signUp')}
            </Link>
          </div>
        </div>
      </header>

      {/* tabIndex={-1}: see the note in (auth)/layout.tsx — a skip-link target must be focusable. */}
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-feed flex-1 px-16 py-24">
        {children}

        <section aria-labelledby="public-join-heading" className="nx-card mt-24 p-24 text-center">
          <h2 id="public-join-heading" className="text-lg">
            {t('public.joinTitle', { brand: brand.name })}
          </h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">{t('public.joinBody')}</p>
          <div className="mt-16 flex flex-wrap justify-center gap-12">
            <Link href="/register" className="nx-btn-primary px-24">
              {t('nav.signUp')}
            </Link>
            <Link href="/login" className="nx-btn-secondary px-24">
              {t('nav.signIn')}
            </Link>
          </div>
        </section>
      </main>

      <footer className="border-t border-border">
        <div className="mx-auto flex max-w-content flex-wrap items-center justify-between gap-16 px-16 py-16 text-xs text-text-muted">
          <p>{t('public.footerNote')}</p>
          <div className="flex flex-wrap items-center gap-16">
            <Link href="/transparency" className="nx-focusable rounded-sm hover:underline">
              {t('public.transparency')}
            </Link>
            <LanguageSwitcher current={locale.requested} />
          </div>
        </div>
      </footer>
    </div>
  );
}
