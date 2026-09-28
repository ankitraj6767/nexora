import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { hasSession } from '@/lib/session';
import { countryOptions, guessCountry } from '@/lib/locale-options';
import { providerName, readPendingSignup } from '@/lib/oauth';
import { AuthForm } from '../../AuthForm';
import { completeOAuthSignup } from '../../oauth-actions';
import { getT } from '@/i18n/server';
import { BrowserTimezone } from '../BrowserTimezone';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('auth.oauthSignup.title') };
}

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
  const t = await getT();

  return (
    <>
      <h1 className="mb-4 text-xl">{t('auth.oauthSignup.title')}</h1>
      <p className="mb-24 text-sm text-text-muted">
        {t('auth.oauthSignup.leadPrefix', { provider: providerName(pending.provider) })}{' '}
        <span className="font-medium text-text">{pending.email}</span>
        {t('auth.oauthSignup.leadSuffix')}
      </p>

      <AuthForm
        action={completeOAuthSignup}
        submitLabel={t('auth.createSubmit')}
        pendingLabel={t('auth.creating')}
      >
        <div>
          <label className="nx-label" htmlFor="displayName">
            {t('auth.name')}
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
            {t('auth.username')}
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
            {t('auth.oauthSignup.handleHelp')}
          </p>
        </div>
        <div>
          <label className="nx-label" htmlFor="countryCode">
            {t('auth.country')}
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
              {t('auth.chooseCountry')}
            </option>
            {countryOptions().map((country) => (
              <option key={country.value} value={country.value}>
                {country.label}
              </option>
            ))}
          </select>
          <p id="country-help" className="mt-4 text-xs text-text-muted">
            {t('auth.oauthSignup.countryHelp')}
          </p>
        </div>
        <div>
          <label className="nx-label" htmlFor="birthDate">
            {t('auth.birthDate')}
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
            {t('auth.oauthSignup.birthHelp')}
          </p>
        </div>
        <BrowserTimezone />
      </AuthForm>

      <p className="mt-24 text-center text-sm text-text-muted">
        <Link
          href="/register"
          className="nx-focusable rounded-sm font-medium text-accent-text hover:underline"
        >
          {t('auth.oauthSignup.useEmail')}
        </Link>
      </p>
    </>
  );
}
