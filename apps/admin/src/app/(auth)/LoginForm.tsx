'use client';

import Link from 'next/link';
import { useActionState } from 'react';
import { signIn, completeMfa, type AuthFormState } from './actions';

/**
 * Staff sign-in, in two steps.
 *
 * One component rather than two routes. The MFA step is bound to a single-use, five-minute,
 * device-bound ticket, so navigating between routes to reach it means either putting the ticket in a
 * URL — where it lands in history and any referrer — or holding it in a store that a refresh empties.
 * Keeping both steps in one component keeps the ticket in memory for exactly as long as it is valid.
 *
 * `returnTo` is a same-origin path the page has already checked; both steps carry it so the step that
 * completes sign-in can go there instead of the overview. The server actions check it again.
 */
export function LoginForm({ returnTo }: { returnTo?: string }) {
  const [passwordState, passwordAction, passwordPending] = useActionState<AuthFormState, FormData>(
    signIn,
    {},
  );
  const [mfaState, mfaAction, mfaPending] = useActionState<AuthFormState, FormData>(
    completeMfa,
    {},
  );

  // The ticket can come from either action: the password step issues it, and a rejected code carries it
  // forward so one typo does not cost a fresh password entry.
  const ticket = mfaState.mfaTicket ?? passwordState.mfaTicket;
  const methods = mfaState.methods ?? passwordState.methods ?? [];

  if (ticket) {
    const offersPasskey = methods.includes('webauthn');

    return (
      <form action={mfaAction} className="space-y-16" noValidate>
        <input type="hidden" name="mfaTicket" value={ticket} />
        {returnTo ? <input type="hidden" name="next" value={returnTo} /> : null}

        <div>
          <h1 className="text-xl">Confirm it&rsquo;s you</h1>
          <p className="mt-4 text-sm text-text-muted">
            Staff accounts require a second factor on every sign-in.
          </p>
        </div>

        {/*
          role="alert" so the message is announced. Without it a screen-reader user submits, hears
          nothing, and has no way to know the attempt failed.
        */}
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
            // Not `pattern="[0-9]{6}"`: a recovery code is alphanumeric and longer, and the server
            // accepts either in this one field precisely because the user types them into one box.
            // Constraining the input to digits would make recovery codes unenterable.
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

        {offersPasskey ? (
          <p className="text-xs text-text-subtle">
            This account also has a passkey. Passkey sign-in from the console is not wired up yet —
            use your authenticator code here, then enrol or manage passkeys from account settings.
          </p>
        ) : null}
      </form>
    );
  }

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
    </form>
  );
}
