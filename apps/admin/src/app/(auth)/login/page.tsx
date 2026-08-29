import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { hasSession } from '@/lib/session';
import { LoginForm } from '../LoginForm';

export const metadata: Metadata = { title: 'Sign in' };

export default async function LoginPage() {
  // Presence only, which is all this needs to decide. Somebody who already has a session should not be
  // looking at a sign-in form; whether that session is actually valid is the console layout's question,
  // and it will bounce them straight back here if it is not.
  if (await hasSession()) {
    redirect('/');
  }
  return <LoginForm />;
}
