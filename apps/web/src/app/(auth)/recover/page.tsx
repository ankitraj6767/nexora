import Link from 'next/link';
import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Secure your account' };

/**
 * The target of the contact-change alert (`AuthMailer.sendContactChangeAlert` → `/recover`).
 *
 * That mail goes to the address being moved *away from*, so the reader may be the rightful owner of an
 * account somebody else is taking over. The one action that works from there without a session is a
 * password reset to the old address — which the change record still honours — and a reset ends every
 * session, including the intruder's. So this page says that plainly and points at it.
 */
export default function RecoverPage() {
  return (
    <>
      <h1 className="mb-4 text-xl">Didn’t make that change?</h1>
      <p className="mb-16 text-sm text-text-muted">
        Reset your password using the email address that received our alert. Resetting signs out
        every device, including one that is not yours, and your address can then be restored from
        Settings.
      </p>
      <Link href="/forgot-password" className="nx-btn-primary mb-16 w-full">
        Reset my password
      </Link>
      <p className="text-sm text-text-muted">
        Already signed in on a device you trust? Review your devices in{' '}
        <Link
          href="/settings/security"
          className="nx-focusable rounded-sm font-medium text-accent-text hover:underline"
        >
          Security settings
        </Link>
        .
      </p>
    </>
  );
}
