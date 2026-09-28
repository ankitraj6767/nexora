import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { hasSession } from '@/lib/session';
import { phoneSignInAvailable } from '@/lib/capabilities';
import { countryOptions, guessCountry } from '@/lib/locale-options';
import { readInviteToken } from '@/lib/invite-cookie';
import { getT } from '@/i18n/server';
import { PhoneRegister } from './PhoneRegister';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('auth.phoneRegister.title') };
}

/**
 * Sign up with a phone number instead of an email — `POST /auth/register/phone/{start,verify}`.
 *
 * Only reachable when `/meta/config` reports `capabilities.phoneSignIn` (the server can text codes); otherwise it
 * sends people to the email form rather than offering a flow that cannot deliver. A pending invite rides along in
 * its httpOnly cookie and is read by the action, never by this page.
 */
export default async function PhoneRegisterPage() {
  if (await hasSession()) {
    redirect('/feed');
  }
  if (!(await phoneSignInAvailable())) {
    redirect('/register');
  }
  const t = await getT();
  const guessed = guessCountry((await headers()).get('accept-language'));
  const invited = (await readInviteToken()) !== undefined;

  return (
    <>
      <h1 className="mb-4 text-xl">{t('auth.phoneRegister.title')}</h1>
      <p className="mb-24 text-sm text-text-muted">{t('auth.phoneRegister.lead')}</p>
      {invited ? (
        <p className="mb-24 rounded-md border border-border bg-accent-subtle px-12 py-8 text-sm text-text">
          {t('auth.phoneRegister.inviteNotice')}
        </p>
      ) : null}

      <PhoneRegister countries={countryOptions()} guessedCountry={guessed} />

      <p className="mt-24 text-center text-sm text-text-muted">
        <Link
          href="/register"
          className="nx-focusable rounded-sm font-medium text-accent-text hover:underline"
        >
          {t('auth.phoneRegister.useEmail')}
        </Link>
      </p>
      <p className="mt-8 text-center text-sm text-text-muted">
        {t('auth.haveAccount')}{' '}
        <Link
          href="/login"
          className="nx-focusable rounded-sm font-medium text-accent-text hover:underline"
        >
          {t('auth.signInSubmit')}
        </Link>
      </p>
    </>
  );
}
