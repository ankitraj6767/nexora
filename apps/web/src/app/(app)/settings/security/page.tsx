import Link from 'next/link';
import type { Metadata } from 'next';
import { Suspense } from 'react';
import { api } from '@/lib/api';
import { PasswordPanel } from './PasswordPanel';
import { TotpPanel } from './TotpPanel';
import { PasskeysPanel } from './PasskeysPanel';
import { currentPasskeyBinding } from './passkey-session';
import { StepUpScopeProvider } from './useStepUp';
import { EmailPanel } from './EmailPanel';
import { PhonePanel } from './PhonePanel';
import { ConnectedAccountsPanel } from './ConnectedAccountsPanel';
import { readSecuritySettings } from './security-read';
import { oauthErrorMessage } from '@/lib/oauth';
import { getViewer } from '@/lib/viewer';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('settings.security') };
}

const READ_DEADLINE_MS = 5_000;

function Unavailable({
  title,
  description,
  retry,
}: {
  title?: string;
  description: string;
  retry: string;
}) {
  return (
    <section aria-label={title} className="nx-card p-16">
      {title ? <h2 className="text-base font-semibold">{title}</h2> : null}
      <p role="alert" className="mt-4 text-sm text-text">
        {description}
      </p>
      <form action="/settings/security" method="get" className="mt-12">
        <button type="submit" className="nx-btn-secondary">
          {retry}
        </button>
      </form>
    </section>
  );
}

async function SecurityPanels({
  searchParams,
}: {
  searchParams: Promise<{ connected?: string; oauth?: string }>;
}) {
  const [t, { connected: justConnected, oauth }, settings, viewer] = await Promise.all([
    getT(),
    searchParams,
    readSecuritySettings((path, options) =>
      api<unknown>(path, { ...options, signal: AbortSignal.timeout(READ_DEADLINE_MS) }),
    ),
    getViewer().catch(() => null),
  ]);
  const retry = t('common.retry');
  const sectionError = t('security.sectionLoadError');
  if (settings.kind === 'mfaUnavailable' || !settings.factors) {
    return <Unavailable description={t('security.loadError')} retry={retry} />;
  }

  const { mfa, factors, passkeys, phone, connected } = settings;
  const passkeyBinding =
    viewer?.kind === 'signed-in' && typeof viewer.me.userId === 'string'
      ? await currentPasskeyBinding(viewer.me.userId)
      : null;
  const scope =
    passkeyBinding && viewer?.kind === 'signed-in' && typeof viewer.me.userId === 'string'
      ? { userId: viewer.me.userId, binding: passkeyBinding }
      : null;
  return (
    <StepUpScopeProvider key={passkeyBinding ?? 'unavailable'} scope={scope}>
      {scope ? (
        <TotpPanel
          key={'totp:' + scope.binding}
          userId={scope.userId}
          binding={scope.binding}
          enrolled={mfa.totpEnrolled}
          recoveryCodesRemaining={mfa.recoveryCodesRemaining}
          factors={factors}
        />
      ) : (
        <Unavailable title={t('security.totp.heading')} description={sectionError} retry={retry} />
      )}
      {passkeys.kind === 'ready' &&
      viewer?.kind === 'signed-in' &&
      typeof viewer.me.userId === 'string' &&
      passkeyBinding ? (
        <PasskeysPanel
          key={'passkey:' + passkeyBinding}
          userId={viewer.me.userId}
          binding={passkeyBinding}
          passkeys={passkeys.value}
          factors={factors}
        />
      ) : passkeys.kind === 'unavailable' || passkeys.kind === 'ready' ? (
        <Unavailable
          title={t('security.passkeys.heading')}
          description={sectionError}
          retry={retry}
        />
      ) : (
        <section className="nx-card p-16">
          <h2 className="text-base font-semibold">{t('security.passkeys.heading')}</h2>
          <p className="mt-4 text-xs text-text-muted">{t('security.passkeysUnavailable')}</p>
        </section>
      )}
      {viewer?.kind === 'signed-in' && typeof viewer.me.userId === 'string' ? (
        <EmailPanel key={'email:' + viewer.me.userId} userId={viewer.me.userId} factors={factors} />
      ) : (
        <Unavailable title={t('security.email.heading')} description={sectionError} retry={retry} />
      )}
      {phone.kind === 'ready' &&
      viewer?.kind === 'signed-in' &&
      typeof viewer.me.userId === 'string' ? (
        <PhonePanel
          key={'phone:' + viewer.me.userId}
          userId={viewer.me.userId}
          status={phone.value}
          factors={factors}
        />
      ) : (
        <Unavailable
          title={t('auth.phoneRegister.number')}
          description={sectionError}
          retry={retry}
        />
      )}
      {connected.kind === 'ready' && scope ? (
        <ConnectedAccountsPanel
          key={'connected:' + scope.binding}
          userId={scope.userId}
          binding={scope.binding}
          status={connected.value}
          factors={factors}
          notice={
            (justConnected === 'google' || justConnected === 'apple') &&
            connected.value.connected.some((row) => row.provider === justConnected.toUpperCase())
              ? t('security.connected.justConnected', {
                  provider: justConnected === 'google' ? 'Google' : 'Apple',
                })
              : oauthErrorMessage(oauth)
          }
        />
      ) : (
        <Unavailable
          title={t('security.connected.heading')}
          description={sectionError}
          retry={retry}
        />
      )}
    </StepUpScopeProvider>
  );
}

/** This independent owner read does not depend on any second-factor settings response. */
async function PasswordSettings() {
  const [t, viewer] = await Promise.all([getT(), getViewer().catch(() => null)]);
  const binding =
    viewer?.kind === 'signed-in' && typeof viewer.me.userId === 'string'
      ? await currentPasskeyBinding(viewer.me.userId)
      : null;
  return binding && viewer?.kind === 'signed-in' && typeof viewer.me.userId === 'string' ? (
    <PasswordPanel key={binding} userId={viewer.me.userId} binding={binding} />
  ) : (
    <Unavailable
      title={t('auth.password')}
      description={t('security.sectionLoadError')}
      retry={t('common.retry')}
    />
  );
}

/**
 * A signed-in user responding to a security alert needs the device link and password change even
 * when a different settings service cannot respond. Those two actions have their own server gates.
 */
export default async function SecuritySettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ connected?: string; oauth?: string }>;
}) {
  const t = await getT();
  return (
    <div className="space-y-24">
      <div>
        <Link
          href="/settings"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>
          {t('settings.back')}
        </Link>
        <h1 className="mt-4 text-xl">{t('settings.security')}</h1>
      </div>
      <Link
        href="/settings/security/sessions"
        className="nx-card nx-focusable flex items-center justify-between gap-16 p-16 hover:bg-surface-hover"
      >
        <span>
          <span className="block text-sm font-semibold text-text">
            {t('security.sessions.title')}
          </span>
          <span className="mt-2 block text-xs text-text-muted">
            {t('security.sessionsLinkDesc')}
          </span>
        </span>
        <span aria-hidden="true" className="text-text-subtle">
          →
        </span>
      </Link>
      <Suspense fallback={<p role="status">{t('security.loadingOtherSettings')}</p>}>
        <PasswordSettings />
      </Suspense>
      <Suspense fallback={<p role="status">{t('security.loadingOtherSettings')}</p>}>
        <SecurityPanels searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
