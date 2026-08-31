import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { hasSession } from '@/lib/session';
import { LoginForm } from '../LoginForm';

export const metadata: Metadata = { title: 'Sign in' };

export default async function LoginPage() {
  // Presence only. Somebody who already has a session should not see a sign-in form; whether that
  // session is actually valid is the studio layout's question, and it bounces them back here if not.
  if (await hasSession()) {
    redirect('/');
  }
  return <LoginForm />;
}
