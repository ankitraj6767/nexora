import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { readMfaChallenge } from '@/lib/mfa-challenge';
import { AuthForm } from '../../AuthForm';
import { cancelMfa, completeMfa } from '../../actions';
import { PasskeyButton } from './PasskeyButton';

export const metadata: Metadata = { title: 'Confirm it’s you' };

/**
 * The second step of sign-in, for accounts with a passkey or an authenticator app.
 *
 * Offers exactly the factors the server said this account can produce (`methods` on the password step),
 * in the server's order. A recovery code is accepted in the same box as an authenticator code, because the
 * server accepts either on one route and two boxes would make the user guess which one they need.
 */
export default async function MfaPage() {
  const challenge = await readMfaChallenge();
  if (!challenge) {
    // No pending sign-in — a refresh after it expired, or a bookmarked URL. The password step is the only
    // way to get a new ticket.
    redirect('/login');
  }

  const passkey = challenge.methods.includes('webauthn');
  const code = challenge.methods.includes('totp') || challenge.methods.includes('recovery-code');
  // A method list we do not recognise still gets the code box: the server is the judge of what it
  // accepts, and a blank screen would strand the user.
  const showCode = code || !passkey;

  return (
    <>
      <h1 className="mb-4 text-xl">Confirm it’s you</h1>
      <p className="mb-24 text-sm text-text-muted">
        Your password was right. Your account also asks for a second step.
      </p>

      <div className="space-y-24">
        {passkey ? <PasskeyButton primary={true} /> : null}

        {passkey && showCode ? (
          <p className="text-center text-xs uppercase tracking-wide text-text-subtle">or</p>
        ) : null}

        {showCode ? (
          <AuthForm
            action={completeMfa}
            submitLabel="Continue"
            pendingLabel="Checking…"
            variant={passkey ? 'secondary' : 'primary'}
          >
            <div>
              <label className="nx-label" htmlFor="code">
                Authenticator or recovery code
              </label>
              <input
                id="code"
                name="code"
                type="text"
                className="nx-input text-center text-lg tracking-[0.2em]"
                autoComplete="one-time-code"
                autoCapitalize="off"
                spellCheck={false}
                maxLength={24}
                autoFocus={!passkey}
                required
                aria-describedby="code-help"
              />
              <p id="code-help" className="mt-4 text-xs text-text-muted">
                The six-digit code from your authenticator app. Lost your phone? Enter one of the
                recovery codes you saved — each works once.
              </p>
            </div>
          </AuthForm>
        ) : null}

        <form action={cancelMfa}>
          <button type="submit" className="nx-btn-ghost w-full">
            Use a different account
          </button>
        </form>
      </div>
    </>
  );
}
