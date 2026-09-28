import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { hasSession } from '@/lib/session';
import { phoneSignInAvailable } from '@/lib/capabilities';
import { getT } from '@/i18n/server';
import { PhoneSignIn } from './PhoneSignIn';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('auth.phoneSignIn') };
}

/**
 * Sign in with a code texted to a number already verified on an account. Only reachable when the server
 * reports it can send texts; otherwise the route sends people back to the password form rather than
 * offering a flow that cannot deliver.
 */
export default async function PhoneLoginPage() {
  if (await hasSession()) {
    redirect('/feed');
  }
  if (!(await phoneSignInAvailable())) {
    redirect('/login');
  }
  const t = await getT();

  return (
    <>
      <h1 className="mb-4 text-xl">{t('auth.phoneSignIn')}</h1>
      <p className="mb-24 text-sm text-text-muted">{t('auth.phoneLogin.lead')}</p>
      <PhoneSignIn hint={t('auth.phoneLogin.hint')} />
      <p className="mt-24 text-center text-sm text-text-muted">
        <Link
          href="/login"
          className="nx-focusable rounded-sm font-medium text-accent-text hover:underline"
        >
          {t('auth.phoneLogin.usePassword')}
        </Link>
      </p>
    </>
  );
}
