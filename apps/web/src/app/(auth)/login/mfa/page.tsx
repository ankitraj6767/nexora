import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { readMfaChallenge } from '@/lib/mfa-challenge';
import { webauthnAvailable } from '@/lib/capabilities';
import { AuthForm } from '../../AuthForm';
import { cancelMfa, completeMfa } from '../../actions';
import { getT } from '@/i18n/server';
import { PasskeyButton } from './PasskeyButton';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('auth.mfa.title') };
}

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

  // The account has a passkey *and* this deployment can run the ceremony. With the capability off, the code box
  // is what is offered (see `showCode`), rather than a button that cannot work.
  const passkey = challenge.methods.includes('webauthn') && (await webauthnAvailable());
  const code = challenge.methods.includes('totp') || challenge.methods.includes('recovery-code');
  // A method list we do not recognise still gets the code box: the server is the judge of what it
  // accepts, and a blank screen would strand the user.
  const showCode = code || !passkey;
  const t = await getT();

  return (
    <>
      <h1 className="mb-4 text-xl">{t('auth.mfa.title')}</h1>
      <p className="mb-24 text-sm text-text-muted">{t('auth.mfa.lead')}</p>

      <div className="space-y-24">
        {passkey ? <PasskeyButton primary={true} /> : null}

        {passkey && showCode ? (
          <p className="text-center text-xs uppercase tracking-wide text-text-subtle">
            {t('auth.or')}
          </p>
        ) : null}

        {showCode ? (
          <AuthForm
            action={completeMfa}
            submitLabel={t('common.continue')}
            pendingLabel={t('auth.checking')}
            variant={passkey ? 'secondary' : 'primary'}
          >
            <div>
              <label className="nx-label" htmlFor="code">
                {t('auth.mfa.codeLabel')}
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
                {t('auth.mfa.codeHelp')}
              </p>
            </div>
          </AuthForm>
        ) : null}

        <form action={cancelMfa}>
          <button type="submit" className="nx-btn-ghost w-full">
            {t('auth.mfa.differentAccount')}
          </button>
        </form>
      </div>
    </>
  );
}
