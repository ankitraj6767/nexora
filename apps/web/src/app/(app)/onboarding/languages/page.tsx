import Link from 'next/link';
import type { Metadata } from 'next';
import { brand } from '@nexora/design-tokens';
import { getFormatLocale, getT } from '@/i18n/server';
import { contentLanguageOptions } from '@/lib/content-languages';
import { languageOptions, timezoneOptions } from '@/lib/locale-options';
import {
  readOwnedLocalePreferences,
  type AccountPreferences,
} from '../../settings/preferences-actions';
import { getViewer } from '@/lib/viewer';
import { currentPasskeyBinding } from '../../settings/security/passkey-session';
import { OnboardingShell } from '../OnboardingShell';
import { LanguagesStep } from './LanguagesStep';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('onboarding.languageMetaTitle') };
}

/**
 * The language step: `GET /users/me/preferences` for what is stored, `PATCH` (via the shared settings action) to
 * change it. Early in the sequence on purpose — every step after this renders in the language chosen here, because
 * a fresh document reads the saved account catalogue.
 *
 * <h2>Three things, one save</h2>
 * The interface language, the timezone, and the content languages — which languages somebody wants to *read* posts
 * in (SET-09; `contentLanguages` on the same endpoint since V1073). Discover prefers posts in those languages and
 * never hides the rest. The translation choice is left to Settings → Language: there is no translation yet, and a
 * first-run screen is not the place to ask about a feature that does not exist.
 *
 * Skippable like every step (the shell's link); skipping keeps what registration stored.
 */
export default async function OnboardingLanguages() {
  const t = await getT();
  const formatLocale = await getFormatLocale();
  const viewer = await getViewer().catch(() => null);
  const userId =
    viewer?.kind === 'signed-in' && viewer.me.isSelf === true ? viewer.me.userId : undefined;
  const binding = typeof userId === 'string' ? await currentPasskeyBinding(userId) : null;
  const prefs: AccountPreferences | null =
    userId && binding ? await readOwnedLocalePreferences(userId, binding) : null;
  return (
    <OnboardingShell
      step="languages"
      title={t('onboarding.languageTitle')}
      description={t('onboarding.languageLead', { brand: brand.name })}
    >
      {prefs === null || !userId || !binding ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-sm text-text">{t('onboarding.languageLoadError')}</p>
          <Link href="/onboarding/languages" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : (
        <LanguagesStep
          key={userId + ':' + binding}
          userId={userId}
          binding={binding}
          initial={prefs}
          languages={languageOptions()}
          timezones={timezoneOptions()}
          contentLanguages={contentLanguageOptions(formatLocale)}
          displayLocale={formatLocale}
        />
      )}
    </OnboardingShell>
  );
}
