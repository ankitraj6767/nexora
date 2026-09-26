import Link from 'next/link';
import type { Metadata } from 'next';
import { AuthForm } from '../AuthForm';
import { resetPassword } from '../actions';

export const metadata: Metadata = {
  title: 'Choose a new password',
  // The URL carries a single-use credential. Never indexable, and no referrer leaves this page.
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

/**
 * The target of the emailed reset link (`AuthMailer.sendPasswordResetLink` → `/reset-password?token=`).
 *
 * The token is not checked on render — the only way to check it is to spend it, and a page that burned
 * the token on load would fail for anybody whose mail client prefetches links. It is checked on submit.
 */
export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;

  if (!token) {
    return (
      <>
        <h1 className="mb-4 text-xl">This link is incomplete</h1>
        <p className="mb-24 text-sm text-text-muted">
          Open the link from your email again. If it still does not work, it may have expired — you
          can request a new one.
        </p>
        <Link href="/forgot-password" className="nx-btn-primary w-full">
          Request a new link
        </Link>
      </>
    );
  }

  return (
    <>
      <h1 className="mb-4 text-xl">Choose a new password</h1>
      <p className="mb-24 text-sm text-text-muted">
        Setting a new password signs you out everywhere, including any device you do not recognise.
      </p>

      <AuthForm action={resetPassword} submitLabel="Save new password" pendingLabel="Saving…">
        <input type="hidden" name="token" value={token} />
        <div>
          <label className="nx-label" htmlFor="password">
            New password
          </label>
          <input
            id="password"
            name="password"
            type="password"
            className="nx-input"
            autoComplete="new-password"
            minLength={12}
            autoFocus
            required
            aria-describedby="password-hint"
          />
          <p id="password-hint" className="mt-4 text-xs text-text-muted">
            At least 12 characters. Avoid your name, your email, or a password you use elsewhere.
          </p>
        </div>
        <div>
          <label className="nx-label" htmlFor="confirm">
            Confirm new password
          </label>
          <input
            id="confirm"
            name="confirm"
            type="password"
            className="nx-input"
            autoComplete="new-password"
            required
          />
        </div>
      </AuthForm>
    </>
  );
}
