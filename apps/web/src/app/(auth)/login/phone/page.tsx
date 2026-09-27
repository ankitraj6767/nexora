import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { hasSession } from '@/lib/session';
import { phoneSignInAvailable } from '@/lib/capabilities';
import { PhoneSignIn } from './PhoneSignIn';

export const metadata: Metadata = { title: 'Sign in with a text message' };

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

  return (
    <>
      <h1 className="mb-4 text-xl">Sign in with a text message</h1>
      <p className="mb-24 text-sm text-text-muted">
        We’ll text a code to the number on your account. If you use an authenticator app or a
        passkey, you’ll still be asked for it.
      </p>
      <PhoneSignIn hint="Include the country code, like +91." />
      <p className="mt-24 text-center text-sm text-text-muted">
        <Link
          href="/login"
          className="nx-focusable rounded-sm font-medium text-accent-text hover:underline"
        >
          Sign in with your password instead
        </Link>
      </p>
    </>
  );
}
