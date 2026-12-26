import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { hasSession } from '@/lib/session';
import { localLogoutVerified, parseLogoutReview } from '@/lib/logout-status';
import { AuthForm } from '../AuthForm';
import { signIn } from '../actions';
import { signInCapabilities } from '@/lib/capabilities';
import { oauthErrorMessage } from '@/lib/oauth';
import { ProviderButtons } from '../ProviderButtons';
import { PasskeyLogin } from './PasskeyLogin';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('auth.signInTitle') };
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ reset?: string; expired?: string; oauth?: string; logout?: string }>;
}) {
  const { reset, expired, oauth, logout } = await searchParams;
  const review = parseLogoutReview(logout);
  // A failed cookie clear must not redirect someone silently into their still-active
  // app or mount a replacement login form. Only inspect the local credential cookies.
  if (review && !(await localLogoutVerified())) {
    const t = await getT();
    return (
      <section className="space-y-16" aria-labelledby="logout-review-title">
        <h1 id="logout-review-title" className="text-xl">
          {t('auth.logoutReviewTitle')}
        </h1>
        <div
          role="alert"
          className="space-y-8 rounded-md border border-danger bg-danger-subtle px-12 py-8 text-sm text-text"
        >
          <p>{t('auth.logoutLocalUnconfirmed')}</p>
          {review === 'remote' || review === 'both' ? (
            <p>{t('auth.logoutBothUnconfirmed')}</p>
          ) : null}
        </div>
        <Link href="/settings/security" prefetch={false} className="nx-btn-secondary w-full">
          {t('auth.logoutReviewSessions')}
        </Link>
        <Link href="/login" prefetch={false} className="nx-btn-secondary w-full">
          {t('auth.logoutCheckSignIn')}
        </Link>
      </section>
    );
  }
  // Checked server-side: an ordinary already-signed-in visitor is still redirected before any render.
  if (await hasSession()) redirect('/feed');
  const t = await getT();
  const capabilities = await signInCapabilities();
  const phone = capabilities.phone;
  const oauthError = oauthErrorMessage(oauth);

  return (
    <>
      <h1 className="mb-4 text-xl">{t('auth.signInTitle')}</h1>
      <p className="mb-24 text-sm text-text-muted">{t('auth.welcomeBack')}</p>

      {review === 'remote' || review === 'both' ? (
        <div
          role="alert"
          className="mb-16 rounded-md border border-danger bg-danger-subtle px-12 py-8 text-sm text-text"
        >
          {t('auth.logoutRemoteUnconfirmed')}
        </div>
      ) : null}

      {oauthError ? (
        <div
          role="alert"
          className="mb-16 rounded-md border border-danger bg-danger-subtle px-12 py-8 text-sm text-text"
        >
          {oauthError}
        </div>
      ) : null}

      {reset === '1' ? (
        <div
          role="status"
          className="mb-16 rounded-md border border-border bg-surface-sunken px-12 py-8 text-sm text-text"
        >
          {t('auth.resetDone')}
        </div>
      ) : expired === '1' ? (
        <div
          role="status"
          className="mb-16 rounded-md border border-border bg-surface-sunken px-12 py-8 text-sm text-text"
        >
          {t('auth.expired')}
        </div>
      ) : null}

      <AuthForm
        action={signIn}
        submitLabel={t('auth.signInSubmit')}
        pendingLabel={t('auth.signingIn')}
      >
        <div>
          <label className="nx-label" htmlFor="identifier">
            {t('auth.identifier')}
          </label>
          <input
            id="identifier"
            name="identifier"
            type="text"
            className="nx-input"
            // `webauthn` lets a browser with conditional UI offer saved passkeys in this field's autofill
            // (PasskeyLogin starts that request). Only added when passkey sign-in works here.
            autoComplete={capabilities.passkey ? 'username webauthn' : 'username'}
            // Autofocus on a single-purpose screen whose only task is this form. It would be wrong
            // on a content page, where it steals focus from the reading position.
            autoFocus
            required
          />
        </div>

        <div>
          <label className="nx-label" htmlFor="password">
            {t('auth.password')}
          </label>
          <input
            id="password"
            name="password"
            type="password"
            className="nx-input"
            autoComplete="current-password"
            required
          />
          {/*
            Below the password field, not beside its label.
            Visually beside the label reads well, but in the DOM it sits between the two inputs — so
            Tab from the identifier lands on this link instead of the password box, and Enter then
            navigates away mid-sign-in. A keyboard user could not complete the form. Caught by
            e2e/accessibility.spec.ts, which is the reason that test exists.
          */}
          <div className="mt-4 text-end">
            <Link
              href="/forgot-password"
              className="nx-focusable rounded-sm text-sm text-accent-text hover:underline"
            >
              {t('auth.forgot')}
            </Link>
          </div>
        </div>
      </AuthForm>

      <ProviderButtons google={capabilities.google} apple={capabilities.apple} />

      {capabilities.passkey ? <PasskeyLogin /> : null}

      {phone ? (
        <Link href="/login/phone" className="nx-btn-secondary mt-8 w-full">
          {t('auth.phoneSignIn')}
        </Link>
      ) : null}

      <p className="mt-24 text-center text-sm text-text-muted">
        {t('auth.newHere')}{' '}
        <Link
          href="/register"
          className="nx-focusable rounded-sm font-medium text-accent-text hover:underline"
        >
          {t('auth.createAccount')}
        </Link>
      </p>
    </>
  );
}
