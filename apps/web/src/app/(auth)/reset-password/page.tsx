import Link from 'next/link';
import type { Metadata } from 'next';
import { AuthForm } from '../AuthForm';
import { resetPassword } from '../actions';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: (await getT())('auth.resetTitle'),
    // The URL carries a single-use credential. Never indexable, and no referrer leaves this page.
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

/**
 * The target of the emailed reset link (`AuthMailer.sendPasswordResetLink` → `/reset-password?token=`).
 *
 * The token is not checked on render — the only way to check it is to spend it, and a page that burned
 * the token on load would fail for anybody whose mail client prefetches links. It is checked on submit.
 */
export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;
  const t = await getT();

  if (!token) {
    return (
      <>
        <h1 className="mb-4 text-xl">{t('auth.resetPassword.incompleteTitle')}</h1>
        <p className="mb-24 text-sm text-text-muted">{t('auth.resetPassword.incompleteBody')}</p>
        <Link href="/forgot-password" className="nx-btn-primary w-full">
          {t('auth.resetPassword.requestNew')}
        </Link>
      </>
    );
  }

  return (
    <>
      <h1 className="mb-4 text-xl">{t('auth.resetTitle')}</h1>
      <p className="mb-24 text-sm text-text-muted">{t('auth.resetPassword.lead')}</p>

      <AuthForm
        action={resetPassword}
        submitLabel={t('auth.resetPassword.submit')}
        pendingLabel={t('common.saving')}
      >
        <input type="hidden" name="token" value={token} />
        <div>
          <label className="nx-label" htmlFor="password">
            {t('auth.newPassword')}
          </label>
          <input
            id="password"
            name="password"
            type="password"
            className="nx-input"
            autoComplete="new-password"
            minLength={12}
            autoFocus
            required
            aria-describedby="password-hint"
          />
          <p id="password-hint" className="mt-4 text-xs text-text-muted">
            {t('auth.resetPassword.hint')}
          </p>
        </div>
        <div>
          <label className="nx-label" htmlFor="confirm">
            {t('auth.phoneReset.confirm')}
          </label>
          <input
            id="confirm"
            name="confirm"
            type="password"
            className="nx-input"
            autoComplete="new-password"
            required
          />
        </div>
      </AuthForm>

      <Link href="/forgot-password" prefetch={false} className="nx-btn-secondary mt-16 w-full">
        {t('auth.resetPassword.requestNew')}
      </Link>
    </>
  );
}
