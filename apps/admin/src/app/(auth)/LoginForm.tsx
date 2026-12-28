'use client';

import Link from 'next/link';
import { useActionState } from 'react';
import type { StaffFactor } from '@/lib/staff-mfa';
import { StaffMfaForm } from './StaffMfaForm';
import { signIn, type AuthFormState } from './actions';

/** The first step issues a short-lived server-held, device-bound challenge. Only the offered
 * factor metadata reaches this component. The HTTP-only cookie is distinct from either session. */
export function LoginForm({
  returnTo,
  passkeysAvailable,
  initialMfa,
}: {
  returnTo?: string;
  passkeysAvailable: boolean;
  initialMfa?: { methods: readonly StaffFactor[] };
}) {
  const [passwordState, passwordAction, passwordPending] = useActionState<AuthFormState, FormData>(
    signIn,
    {},
  );
  const methods = passwordState.mfaRequired ? passwordState.methods : initialMfa?.methods;
  if (methods?.length)
    return (
      <StaffMfaForm methods={methods} passkeysAvailable={passkeysAvailable} returnTo={returnTo} />
    );

  return (
    <form action={passwordAction} className="space-y-16" noValidate>
      {returnTo ? <input type="hidden" name="next" value={returnTo} /> : null}
      <div>
        <h1 className="text-xl">Console sign-in</h1>
        <p className="mt-4 text-sm text-text-muted">
          For trust &amp; safety and operations staff. Every action here is recorded.
        </p>
      </div>

      {returnTo ? (
        /*
          The session cookies are `sameSite: strict`, so a browser withholds them on a link followed from
          another site — a mail client, for an invitation. Somebody already signed in lands here anyway;
          following this link is a same-site navigation, which does carry them.
        */
        <p className="rounded-md bg-surface-sunken px-12 py-8 text-xs text-text-muted">
          Sign in to continue. Already signed in to this console in this browser?{' '}
          <Link href={returnTo} className="nx-focusable rounded-sm text-accent-text underline">
            Continue without signing in again
          </Link>{' '}
          — links opened from an email don&rsquo;t carry your console session.
        </p>
      ) : null}

      {passwordState.error ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {passwordState.error}
        </p>
      ) : null}

      <div>
        <label htmlFor="identifier" className="nx-label">
          Email or username
        </label>
        <input
          id="identifier"
          name="identifier"
          className="nx-input"
          autoComplete="username"
          autoFocus
          required
        />
      </div>

      <div>
        <label htmlFor="password" className="nx-label">
          Password
        </label>
        <input
          id="password"
          name="password"
          type="password"
          className="nx-input"
          autoComplete="current-password"
          required
        />
      </div>

      <button type="submit" className="nx-btn-primary w-full" disabled={passwordPending}>
        {passwordPending ? 'Signing in…' : 'Continue'}
      </button>
      <p className="text-xs text-text-subtle">
        Forgot your password? Use Forgot password on the main app’s sign-in screen, then return
        here. Password recovery does not complete your required second factor.
      </p>
    </form>
  );
}
