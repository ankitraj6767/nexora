import type { Metadata } from 'next';
import { AuthForm } from '../AuthForm';
import { resendVerification, verifyEmail } from '../actions';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('auth.verify.title') };
}

/**
 * Email verification.
 *
 * The copy says "if that address is not already registered" rather than "we sent you a code",
 * because registration returns an identical 202 whether or not the address was taken — that is a
 * deliberate anti-enumeration control on the server. Promising that a mail was sent would leak
 * exactly what the uniform response is protecting.
 */
export default async function VerifyPage({
  searchParams,
}: {
  searchParams: Promise<{ email?: string }>;
}) {
  const { email } = await searchParams;
  const t = await getT();

  return (
    <>
      <h1 className="mb-4 text-xl">{t('auth.verify.title')}</h1>
      <p className="mb-24 text-sm text-text-muted">
        {t('auth.verify.leadPrefix')}{' '}
        {email ? (
          <span className="font-medium text-text">{email}</span>
        ) : (
          t('auth.verify.yourInbox')
        )}
        {t('auth.verify.leadSuffix')}
      </p>

      <AuthForm
        action={verifyEmail}
        submitLabel={t('auth.verify.submit')}
        pendingLabel={t('auth.verify.confirming')}
      >
        {email ? (
          <input type="hidden" name="email" value={email} />
        ) : (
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
              required
            />
          </div>
        )}

        <div>
          <label className="nx-label" htmlFor="code">
            {t('auth.phoneRegister.code')}
          </label>
          <input
            id="code"
            name="code"
            type="text"
            className="nx-input text-center text-xl tracking-[0.4em]"
            // `one-time-code` lets iOS and Android offer the code from the notification, which
            // removes the app-switch that is where most people abandon this step.
            autoComplete="one-time-code"
            inputMode="numeric"
            pattern="[0-9]{6}"
            maxLength={6}
            autoFocus
            required
          />
        </div>
      </AuthForm>

      <p className="mt-24 text-center text-xs text-text-muted">{t('auth.verify.attemptLimited')}</p>

      {/*
        A separate form, not a second button in the one above: it must not require the code field, and a
        second submit inside one form is where a keyboard user presses Enter and triggers the wrong one.
      */}
      <section aria-labelledby="resend-heading" className="mt-24 border-t border-border pt-24">
        <h2 id="resend-heading" className="mb-8 text-sm font-semibold">
          {t('auth.verify.noCode')}
        </h2>
        <AuthForm
          action={resendVerification}
          submitLabel={t('auth.phoneRegister.resend')}
          pendingLabel={t('common.sending')}
          variant="secondary"
        >
          {email ? (
            <input type="hidden" name="email" value={email} />
          ) : (
            <div>
              <label className="nx-label" htmlFor="resend-email">
                {t('auth.email')}
              </label>
              <input
                id="resend-email"
                name="email"
                type="email"
                className="nx-input"
                autoComplete="email"
                required
              />
            </div>
          )}
        </AuthForm>
      </section>
    </>
  );
}
