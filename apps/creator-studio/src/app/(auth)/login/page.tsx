import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { hasSession } from '@/lib/session';
import { sessionRefreshUnavailable, sessionUnavailableError } from '@/lib/api';
import { LoginForm } from '../LoginForm';
import { readCreatorMfa } from '@/lib/creator-mfa';
import { creatorPasskeysAvailable } from '@/lib/creator-passkey-capability';

export const metadata: Metadata = { title: 'Sign in' };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ expired?: string }>;
}) {
  // The studio validates the session, and a confirmed stale cookie is cleared by the expiry handler.
  const { expired } = await searchParams;
  if (await hasSession()) {
    redirect('/');
  }
  if (await sessionRefreshUnavailable()) {
    throw sessionUnavailableError();
  }
  const [pending, passkeysAvailable] = await Promise.all([
    readCreatorMfa(),
    creatorPasskeysAvailable(),
  ]);
  return (
    <>
      {expired === '1' ? (
        <p role="status" className="mb-12 text-sm text-text-muted">
          Your session ended. Sign in again to continue.
        </p>
      ) : null}
      <LoginForm
        passkeysAvailable={passkeysAvailable}
        initialMfa={pending ? { methods: pending.methods } : undefined}
      />
    </>
  );
}
