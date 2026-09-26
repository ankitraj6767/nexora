import type { Metadata } from 'next';
import { AuthForm } from '../AuthForm';
import { resendVerification, verifyEmail } from '../actions';

export const metadata: Metadata = { title: 'Confirm your email' };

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

  return (
    <>
      <h1 className="mb-4 text-xl">Confirm your email</h1>
      <p className="mb-24 text-sm text-text-muted">
        If that address is not already registered, a six-digit code is on its way to{' '}
        {email ? <span className="font-medium text-text">{email}</span> : 'your inbox'}. It expires
        in 15 minutes.
      </p>

      <AuthForm action={verifyEmail} submitLabel="Confirm" pendingLabel="Confirming…">
        {email ? (
          <input type="hidden" name="email" value={email} />
        ) : (
          <div>
            <label className="nx-label" htmlFor="email">
              Email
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
            Six-digit code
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

      <p className="mt-24 text-center text-xs text-text-muted">
        Codes are attempt-limited. After too many wrong tries you will need a new one.
      </p>

      {/*
        A separate form, not a second button in the one above: it must not require the code field, and a
        second submit inside one form is where a keyboard user presses Enter and triggers the wrong one.
      */}
      <section aria-labelledby="resend-heading" className="mt-24 border-t border-border pt-24">
        <h2 id="resend-heading" className="mb-8 text-sm font-semibold">
          No code?
        </h2>
        <AuthForm
          action={resendVerification}
          submitLabel="Send a new code"
          pendingLabel="Sending…"
          variant="secondary"
        >
          {email ? (
            <input type="hidden" name="email" value={email} />
          ) : (
            <div>
              <label className="nx-label" htmlFor="resend-email">
                Email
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
