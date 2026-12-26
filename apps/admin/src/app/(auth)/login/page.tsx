import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { param } from '@/lib/read';
import { hasSession } from '@/lib/session';
import { sessionRefreshUnavailable, sessionUnavailableError } from '@/lib/api';
import { safeReturnPath } from '@/lib/validate';
import { LoginForm } from '../LoginForm';
import { staffPasskeysAvailable } from '@/lib/staff-passkey-capability';
import { readStaffMfa } from '@/lib/staff-mfa';

export const metadata: Metadata = { title: 'Sign in' };

/**
 * `?next=` is where to go after signing in — a same-origin path only (`safeReturnPath`), so the form cannot
 * be used as an open redirect. The staff invitation page is the one caller today.
 */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const returnTo = safeReturnPath(param(params.next));
  const expired = param(params.expired) === '1';
  // The protected layout validates the session. If it is conclusively dead, the expiry
  // handler clears the cookies before this page is reached again.
  if (await hasSession()) {
    redirect(returnTo ?? '/');
  }
  if (await sessionRefreshUnavailable()) {
    throw sessionUnavailableError();
  }
  const [pending, passkeysAvailable] = await Promise.all([
    readStaffMfa(),
    staffPasskeysAvailable(),
  ]);
  return (
    <>
      {expired ? (
        <p role="status" className="mb-12 text-sm text-text-muted">
          Your session ended. Sign in again to continue.
        </p>
      ) : null}
      <LoginForm
        returnTo={pending?.returnTo ?? returnTo ?? undefined}
        passkeysAvailable={passkeysAvailable}
        initialMfa={pending ? { methods: pending.methods } : undefined}
      />
    </>
  );
}
