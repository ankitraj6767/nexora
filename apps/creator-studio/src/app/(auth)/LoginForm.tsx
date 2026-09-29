'use client';

import { useActionState } from 'react';
import { brand } from '@nexora/design-tokens';
import { signIn, completeMfa, type AuthFormState } from './actions';

/**
 * Creator sign-in, in two steps.
 *
 * One component rather than two routes, so the single-use, device-bound MFA ticket never lands in a
 * URL (and its history and referrer) or in a store a refresh would empty. It stays in memory for
 * exactly as long as it is valid.
 */
export function LoginForm() {
  const [passwordState, passwordAction, passwordPending] = useActionState<AuthFormState, FormData>(
    signIn,
    {},
  );
  const [mfaState, mfaAction, mfaPending] = useActionState<AuthFormState, FormData>(
    completeMfa,
    {},
  );

  const ticket = mfaState.mfaTicket ?? passwordState.mfaTicket;

  if (ticket) {
    return (
      <form action={mfaAction} className="space-y-16" noValidate>
        <input type="hidden" name="mfaTicket" value={ticket} />

        <div>
          <h1 className="text-xl">Confirm it&rsquo;s you</h1>
          <p className="mt-4 text-sm text-text-muted">This account has a second factor enrolled.</p>
        </div>

        {mfaState.error ? (
          <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
            {mfaState.error}
          </p>
        ) : null}

        <div>
          <label htmlFor="code" className="nx-label">
            Authentication code
          </label>
          <input
            id="code"
            name="code"
            className="nx-input"
            autoComplete="one-time-code"
            inputMode="numeric"
            autoFocus
            required
          />
          <p className="mt-4 text-xs text-text-subtle">
            Enter the six-digit code from your authenticator, or one of your recovery codes.
          </p>
        </div>

        <button type="submit" className="nx-btn-primary w-full" disabled={mfaPending}>
          {mfaPending ? 'Verifying…' : 'Verify'}
        </button>
      </form>
    );
  }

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
        Studio uses your existing {brand.name} account. Create one in the main app first, then sign
        in here.
      </p>
    </form>
  );
}
