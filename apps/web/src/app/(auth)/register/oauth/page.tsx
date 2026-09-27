import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { hasSession } from '@/lib/session';
import { countryOptions, guessCountry } from '@/lib/locale-options';
import { providerName, readPendingSignup } from '@/lib/oauth';
import { AuthForm } from '../../AuthForm';
import { completeOAuthSignup } from '../../oauth-actions';
import { BrowserTimezone } from '../BrowserTimezone';

export const metadata: Metadata = { title: 'Finish creating your account' };

/**
 * The second half of signing up with Google or Apple. The email is already verified by the provider and is shown,
 * not asked for; there is no password, because the provider is how this account signs in (one can be set later
 * with "Forgot password").
 */
export default async function OAuthSignupPage() {
  if (await hasSession()) {
    redirect('/feed');
  }
  const pending = await readPendingSignup();
  if (!pending) {
    redirect('/register');
  }
  const guessed = guessCountry((await headers()).get('accept-language'));
  const suggestedHandle = pending.email
    .split('@')[0]
    ?.toLowerCase()
    .replace(/[^a-z0-9_.]/g, '')
    .slice(0, 24);

  return (
    <>
      <h1 className="mb-4 text-xl">Finish creating your account</h1>
      <p className="mb-24 text-sm text-text-muted">
        Signing up with {providerName(pending.provider)} as{' '}
        <span className="font-medium text-text">{pending.email}</span>.
      </p>

      <AuthForm action={completeOAuthSignup} submitLabel="Create account" pendingLabel="Creating…">
        <div>
          <label className="nx-label" htmlFor="displayName">
            Name
          </label>
          <input
            id="displayName"
            name="displayName"
            type="text"
            className="nx-input"
            autoComplete="name"
            maxLength={50}
            defaultValue={pending.suggestedName ?? ''}
            autoFocus
            required
          />
        </div>
        <div>
          <label className="nx-label" htmlFor="handle">
            Username
          </label>
          <input
            id="handle"
            name="handle"
            type="text"
            className="nx-input"
            autoComplete="username"
            pattern="[a-z0-9][a-z0-9_.]{1,22}[a-z0-9]"
            maxLength={24}
            autoCapitalize="none"
            spellCheck={false}
            defaultValue={suggestedHandle && suggestedHandle.length >= 3 ? suggestedHandle : ''}
            aria-describedby="handle-help"
            required
          />
          <p id="handle-help" className="mt-4 text-xs text-text-muted">
            3–24 lower-case letters, numbers, dots or underscores.
          </p>
        </div>
        <div>
          <label className="nx-label" htmlFor="countryCode">
            Country
          </label>
          <select
            id="countryCode"
            name="countryCode"
            className="nx-input"
            defaultValue={guessed ?? ''}
            aria-describedby="country-help"
            required
          >
            <option value="" disabled>
              Choose your country
            </option>
            {countryOptions().map((country) => (
              <option key={country.value} value={country.value}>
                {country.label}
              </option>
            ))}
          </select>
          <p id="country-help" className="mt-4 text-xs text-text-muted">
            Where you live. It sets the privacy protections that apply to you.
          </p>
        </div>
        <div>
          <label className="nx-label" htmlFor="birthDate">
            Date of birth
          </label>
          <input
            id="birthDate"
            name="birthDate"
            type="date"
            className="nx-input"
            aria-describedby="birth-help"
            required
          />
          <p id="birth-help" className="mt-4 text-xs text-text-muted">
            You need to be 13 or older. It is not shown on your profile.
          </p>
        </div>
        <BrowserTimezone />
      </AuthForm>

      <p className="mt-24 text-center text-sm text-text-muted">
        <Link
          href="/register"
          className="nx-focusable rounded-sm font-medium text-accent-text hover:underline"
        >
          Sign up with email instead
        </Link>
      </p>
    </>
  );
}
