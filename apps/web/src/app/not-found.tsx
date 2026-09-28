import Link from 'next/link';
import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { hasSession } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: (await getT())('errors.notFoundMeta'),
    robots: { index: false, follow: false },
  };
}

/**
 * One not-found screen for everything: a missing route, a deleted post, a profile the viewer may not see.
 *
 * Deliberately does not distinguish "does not exist" from "you may not see it" — the API returns 404 for
 * both so that a blocked or private account cannot be probed for, and this page keeps that property.
 */
export default async function NotFound() {
  const t = await getT();
  // A stranger who followed a dead public link has no feed to go to; the home page is their way on.
  const signedIn = await hasSession();
  return (
    <div className="mx-auto max-w-md px-16 py-48">
      <div className="nx-card p-24">
        <h1 className="text-lg">{t('errors.notFoundTitle')}</h1>
        <p className="mt-8 text-sm text-text-muted">{t('errors.notFoundBody')}</p>
        <Link href={signedIn ? '/feed' : '/'} className="nx-btn-primary mt-16">
          {signedIn ? t('errors.goToFeed') : t('errors.goHome')}
        </Link>
      </div>
    </div>
  );
}
