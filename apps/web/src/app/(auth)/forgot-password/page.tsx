import Link from 'next/link';
import type { Metadata } from 'next';
import { AuthForm } from '../AuthForm';
import { requestPasswordReset } from '../actions';

export const metadata: Metadata = { title: 'Reset your password' };

/**
 * Starts a password reset. Linked from sign-in and from the "was this you?" and contact-change mails.
 *
 * The confirmation is the same whether or not the address has an account — see `requestPasswordReset`.
 */
export default function ForgotPasswordPage() {
  return (
    <>
      <h1 className="mb-4 text-xl">Reset your password</h1>
      <p className="mb-24 text-sm text-text-muted">
        Enter the email address on your account and we will send you a link to choose a new
        password.
      </p>

      <AuthForm action={requestPasswordReset} submitLabel="Send reset link" pendingLabel="Sending…">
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
            autoFocus
            required
          />
        </div>
      </AuthForm>

      <p className="mt-24 text-center text-sm text-text-muted">
        Remembered it?{' '}
        <Link
          href="/login"
          className="nx-focusable rounded-sm font-medium text-accent-text hover:underline"
        >
          Back to sign in
        </Link>
      </p>
    </>
  );
}
