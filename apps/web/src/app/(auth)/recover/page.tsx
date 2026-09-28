import Link from 'next/link';
import type { Metadata } from 'next';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('auth.recover.metaTitle') };
}

/**
 * The target of the contact-change alert (`AuthMailer.sendContactChangeAlert` → `/recover`).
 *
 * That mail goes to the address being moved *away from*, so the reader may be the rightful owner of an
 * account somebody else is taking over. The one action that works from there without a session is a
 * password reset to the old address — which the change record still honours — and a reset ends every
 * session, including the intruder's. So this page says that plainly and points at it.
 */
export default async function RecoverPage() {
  const t = await getT();
  return (
    <>
      <h1 className="mb-4 text-xl">{t('auth.recover.title')}</h1>
      <p className="mb-16 text-sm text-text-muted">{t('auth.recover.body')}</p>
      <Link href="/forgot-password" className="nx-btn-primary mb-16 w-full">
        {t('auth.recover.cta')}
      </Link>
      <p className="text-sm text-text-muted">
        {t('auth.recover.devicesPrefix')}{' '}
        <Link
          href="/settings/security"
          className="nx-focusable rounded-sm font-medium text-accent-text hover:underline"
        >
          {t('auth.recover.devicesLink')}
        </Link>
        {t('auth.recover.devicesSuffix')}
      </p>
    </>
  );
}
