import Link from 'next/link';
import type { Metadata } from 'next';
import { AuthForm } from '../AuthForm';
import { requestPasswordReset } from '../actions';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('auth.forgotTitle') };
}

/**
 * Starts a password reset. Linked from sign-in and from the "was this you?" and contact-change mails.
 *
 * The confirmation is the same whether or not the address has an account — see `requestPasswordReset`.
 */
export default async function ForgotPasswordPage() {
  const t = await getT();
  return (
    <>
      <h1 className="mb-4 text-xl">{t('auth.forgotTitle')}</h1>
      <p className="mb-24 text-sm text-text-muted">{t('auth.forgotLead')}</p>

      <AuthForm
        action={requestPasswordReset}
        submitLabel={t('auth.sendReset')}
        pendingLabel={t('common.sending')}
      >
        <div>
          <label className="nx-label" htmlFor="email">
            {t('auth.email')}
          </label>
          <input
            id="email"
            name="email"
            type="email"
            className="nx-input"
            autoComplete="email"
            autoFocus
            required
          />
        </div>
      </AuthForm>

      <p className="mt-24 text-center text-sm text-text-muted">
        {t('auth.remembered')}{' '}
        <Link
          href="/login"
          className="nx-focusable rounded-sm font-medium text-accent-text hover:underline"
        >
          {t('auth.backToSignIn')}
        </Link>
      </p>
    </>
  );
}
