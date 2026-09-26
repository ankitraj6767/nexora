import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import { countryOptions, languageOptions, timezoneOptions } from '@/lib/locale-options';
import type { AccountPreferences } from '../preferences-actions';
import { LanguageForm } from './LanguageForm';

export const metadata: Metadata = { title: 'Language and region' };

const REGION: Record<string, string> = {
  EU_UK: 'European Union / United Kingdom',
  IN: 'India',
  US_STATE: 'United States',
  ROW: 'Rest of world',
};

export default async function LanguageSettingsPage() {
  let prefs: AccountPreferences | null = null;
  let error: string | null = null;
  try {
    prefs = await api<AccountPreferences>('/api/v1/users/me/preferences');
  } catch (caught) {
    error =
      caught instanceof ApiError ? caught.message : 'We could not load your language settings.';
  }

  const country = prefs?.countryCode
    ? (countryOptions().find((option) => option.value === prefs?.countryCode)?.label ??
      prefs.countryCode)
    : null;

  return (
    <div className="space-y-24">
      <div>
        <Link
          href="/settings"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>Settings
        </Link>
        <h1 className="mt-4 text-xl">Language and region</h1>
      </div>

      {error || !prefs ? (
        <div role="alert" className="nx-card p-24">
          <p className="text-sm text-text">
            {error ?? 'We could not load your language settings.'}
          </p>
          <Link href="/settings/language" className="nx-btn-secondary mt-16">
            Try again
          </Link>
        </div>
      ) : (
        <>
          <LanguageForm
            initial={prefs}
            languages={languageOptions()}
            timezones={timezoneOptions()}
          />

          <section aria-labelledby="region-heading" className="nx-card p-16">
            <h2 id="region-heading" className="text-base font-semibold">
              Country and privacy region
            </h2>
            <dl className="mt-8 grid grid-cols-[auto_1fr] gap-x-16 gap-y-4 text-sm">
              <dt className="text-text-muted">Country</dt>
              <dd className="text-text">{country ?? 'Not provided'}</dd>
              <dt className="text-text-muted">Privacy region</dt>
              <dd className="text-text">{REGION[prefs.region] ?? prefs.region}</dd>
            </dl>
            <p className="mt-8 text-xs text-text-muted">
              Your region decides which privacy protections apply by default. It can’t be changed
              here, so it can’t be used to switch those protections off. If you have moved, contact
              support.
            </p>
          </section>
        </>
      )}
    </div>
  );
}
