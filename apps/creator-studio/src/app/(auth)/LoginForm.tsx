'use client';

import { useActionState } from 'react';
import { brand } from '@nexora/design-tokens';
import { signIn, type AuthFormState } from './actions';
import type { CreatorFactor } from '@/lib/creator-mfa';
import { CreatorMfaForm } from './CreatorMfaForm';

/** The first step stores the short-lived, device-bound challenge in the Studio's
 * separate httpOnly pending cookie. Only enrolled-factor metadata reaches the browser. */
export function LoginForm({
  passkeysAvailable,
  initialMfa,
}: {
  passkeysAvailable: boolean;
  initialMfa?: { methods: readonly CreatorFactor[] };
}) {
  const [passwordState, passwordAction, passwordPending] = useActionState<AuthFormState, FormData>(
    signIn,
    {},
  );
  const methods = passwordState.mfaRequired ? passwordState.methods : initialMfa?.methods;
  if (methods?.length)
    return <CreatorMfaForm methods={methods} passkeysAvailable={passkeysAvailable} />;

  return (
    <form action={passwordAction} className="space-y-16" noValidate>
      <div>
        <h1 className="text-xl">Sign in to Studio</h1>
        <p className="mt-4 text-sm text-text-muted">Manage your posts, pages and audience.</p>
      </div>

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
        here. If you have a second factor enrolled, you will still need it here.
      </p>
      <p className="text-xs text-text-subtle">
        Studio uses your existing {brand.name} account. Create one in the main app first, then sign
        in here.
      </p>
    </form>
  );
}
