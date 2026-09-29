import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { hasSession } from '@/lib/session';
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
  searchParams: Promise<{ reset?: string; expired?: string; oauth?: string }>;
}) {
  // Checked server-side. There is no client-readable session to inspect, which is the point of the
  // httpOnly design — and it means an already-signed-in user is redirected before any render.
  if (await hasSession()) {
    redirect('/feed');
  }
  const { reset, expired, oauth } = await searchParams;
  const t = await getT();
  const capabilities = await signInCapabilities();
  const phone = capabilities.phone;
  const oauthError = oauthErrorMessage(oauth);

  return (
    <>
      <h1 className="mb-4 text-xl">{t('auth.signInTitle')}</h1>
      <p className="mb-24 text-sm text-text-muted">{t('auth.welcomeBack')}</p>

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
