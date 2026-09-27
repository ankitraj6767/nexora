import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { hasSession } from '@/lib/session';
import { countryOptions, guessCountry } from '@/lib/locale-options';
import { AuthForm } from '../AuthForm';
import { register } from '../actions';
import { BrowserTimezone } from './BrowserTimezone';
import { signInCapabilities } from '@/lib/capabilities';
import { ProviderButtons } from '../ProviderButtons';

export const metadata: Metadata = { title: 'Create an account' };

export default async function RegisterPage() {
  if (await hasSession()) {
    redirect('/feed');
  }
  const guessed = guessCountry((await headers()).get('accept-language'));
  const countries = countryOptions();
  const capabilities = await signInCapabilities();

  return (
    <>
      <h1 className="mb-4 text-xl">Create your account</h1>
      <p className="mb-24 text-sm text-text-muted">Takes about a minute.</p>

      <AuthForm action={register} submitLabel="Create account" pendingLabel="Creating…">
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
            // Mirrors the server's handle rule. Client validation is a courtesy that saves a round
            // trip; the server is the authority and re-checks, including the reserved-handle list
            // this cannot know about.
            pattern="[a-z0-9][a-z0-9_.]{1,22}[a-z0-9]"
            maxLength={24}
            autoCapitalize="none"
            spellCheck={false}
            aria-describedby="handle-help"
            required
          />
          <p id="handle-help" className="mt-4 text-xs text-text-muted">
            3–24 lower-case letters, numbers, dots or underscores. Starts and ends with a letter or
            number.
          </p>
        </div>

        <div>
          <label className="nx-label" htmlFor="email">
            Email
          </label>
          <input
            id="email"
            name="email"
            type="email"
            className="nx-input"
            autoComplete="email"
            required
          />
        </div>

        <div>
          <label className="nx-label" htmlFor="password">
            Password
          </label>
          <input
            id="password"
            name="password"
            type="password"
            className="nx-input"
            autoComplete="new-password"
            minLength={12}
            aria-describedby="password-help"
            required
          />
          <p id="password-help" className="mt-4 text-xs text-text-muted">
            At least 12 characters. Avoid your name or email.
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
            {countries.map((country) => (
              <option key={country.value} value={country.value}>
                {country.label}
              </option>
            ))}
          </select>
          <p id="country-help" className="mt-4 text-xs text-text-muted">
            Where you live. It sets the privacy protections that apply to you and can’t be changed
            later without contacting support.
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
            You need to be 13 or older. We use this for age-appropriate defaults, and it is not
            shown on your profile.
          </p>
        </div>
        <BrowserTimezone />
      </AuthForm>

      <ProviderButtons google={capabilities.google} apple={capabilities.apple} />

      <p className="mt-24 text-center text-sm text-text-muted">
        Already have an account?{' '}
        <Link
          href="/login"
          className="nx-focusable rounded-sm font-medium text-accent-text hover:underline"
        >
          Sign in
        </Link>
      </p>
    </>
  );
}
