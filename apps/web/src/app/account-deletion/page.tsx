import type { Metadata } from 'next';
import { brand } from '@nexora/design-tokens';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('accountDeletion.metadataTitle') };
}

/** Public website entry. Only signed-in Account Settings can start an actual deletion. */
export default async function AccountDeletionGuide() {
  const t = await getT();

  return (
    <main id="main" tabIndex={-1} className="mx-auto max-w-xl space-y-16 p-24">
      <h1 className="text-xl">{t('accountDeletion.title', { app: brand.name })}</h1>
      <p className="text-sm text-text-muted">{t('accountDeletion.intro')}</p>

      <section aria-labelledby="start-deletion" className="nx-card space-y-12 p-16">
        <h2 id="start-deletion" className="text-base font-semibold">
          {t('accountDeletion.stepsTitle')}
        </h2>
        <p className="text-sm text-text">
          {t('accountDeletion.signInHelp')}{' '}
          <a
            href="/login"
            target="_blank"
            rel="noopener noreferrer"
            className="nx-focusable rounded-sm text-accent-text underline"
          >
            {t('accountDeletion.signInNewTab')}
          </a>
        </p>
        <p className="text-sm text-text">
          {t('accountDeletion.continueHelp', { deleteAction: t('accountData.deleteTitle') })}
        </p>
        <a href="/settings/account#danger" className="nx-btn-primary">
          {t('accountDeletion.openSettings')}
        </a>
        <p className="text-sm text-text-muted">
          <a href="/forgot-password" className="nx-focusable text-accent-text underline">
            {t('auth.forgot')}
          </a>
        </p>
      </section>

      <section aria-labelledby="deletion-effects" className="space-y-8">
        <h2 id="deletion-effects" className="text-base font-semibold">
          {t('accountDeletion.effectsTitle')}
        </h2>
        <p className="text-sm text-text-muted">{t('accountData.deleteBody')}</p>
        <p className="text-sm text-text-muted">{t('accountData.notesBackups')}</p>
      </section>
    </main>
  );
}
