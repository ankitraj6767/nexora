import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { param } from '@/lib/read';
import { hasSession } from '@/lib/session';
import { safeReturnPath } from '@/lib/validate';
import { LoginForm } from '../LoginForm';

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
  const returnTo = safeReturnPath(param((await searchParams).next));
  // Presence only, which is all this needs to decide. Somebody who already has a session should not be
  // looking at a sign-in form; whether that session is actually valid is the console layout's question,
  // and it will bounce them straight back here if it is not.
  if (await hasSession()) {
    redirect(returnTo ?? '/');
  }
  return <LoginForm returnTo={returnTo ?? undefined} />;
}
