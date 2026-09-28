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
import { getT } from '@/i18n/server';
import { readInviteToken } from '@/lib/invite-cookie';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('auth.createAccount') };
}

export default async function RegisterPage() {
  if (await hasSession()) {
    redirect('/feed');
  }
  const t = await getT();
  const guessed = guessCountry((await headers()).get('accept-language'));
  const countries = countryOptions();
  const capabilities = await signInCapabilities();
  // Only whether one is pending; the token itself stays in its httpOnly cookie and is read by the action.
  const invited = (await readInviteToken()) !== undefined;

  return (
    <>
      <h1 className="mb-4 text-xl">{t('auth.registerTitle')}</h1>
      <p className="mb-24 text-sm text-text-muted">{t('auth.registerLead')}</p>
      {invited ? (
        <p className="mb-24 rounded-md border border-border bg-accent-subtle px-12 py-8 text-sm text-text">
          {t('auth.inviteNotice')}
        </p>
      ) : null}

      <AuthForm
        action={register}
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
            {t('auth.usernameHelp')}
          </p>
        </div>

        <div>
          <label className="nx-label" htmlFor="email">
            {t('auth.email')}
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
            {t('auth.password')}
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
            {t('auth.passwordHelp')}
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
            {countries.map((country) => (
              <option key={country.value} value={country.value}>
                {country.label}
              </option>
            ))}
          </select>
          <p id="country-help" className="mt-4 text-xs text-text-muted">
            {t('auth.countryHelp')}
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
            {t('auth.birthHelp')}
          </p>
        </div>
        <BrowserTimezone />
      </AuthForm>

      <ProviderButtons google={capabilities.google} apple={capabilities.apple} />

      {/* Only when this deployment can text codes; the invite cookie is carried by the phone flow too. */}
      {capabilities.phone ? (
        <p className="mt-16 text-center text-sm">
          <Link
            href="/register/phone"
            className="nx-focusable rounded-sm font-medium text-accent-text hover:underline"
          >
            {t('auth.phoneRegister.link')}
          </Link>
        </p>
      ) : null}

      <p className="mt-24 text-center text-sm text-text-muted">
        {t('auth.haveAccount')}{' '}
        <Link
          href="/login"
          className="nx-focusable rounded-sm font-medium text-accent-text hover:underline"
        >
          {t('auth.signInSubmit')}
        </Link>
      </p>
    </>
  );
}
