import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import { PasswordPanel } from './PasswordPanel';
import { TotpPanel } from './TotpPanel';
import { PasskeysPanel, type PasskeyView } from './PasskeysPanel';
import { EmailPanel } from './EmailPanel';
import { PhonePanel, type PhoneStatus } from './PhonePanel';
import { ConnectedAccountsPanel, type ConnectedAccountsStatus } from './ConnectedAccountsPanel';
import { oauthErrorMessage } from '@/lib/oauth';
import { webauthnAvailable } from '@/lib/capabilities';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('settings.security') };
}

interface MfaStatus {
  totpEnrolled: boolean;
  recoveryCodesRemaining: number;
  methods: string[];
  webauthnCredentials: number;
  webauthnAvailable: boolean;
}

/**
 * Security: password, second factors, passkeys, email, phone, and a link to devices.
 *
 * Linked from the security-alert and contact-change emails (`AuthMailer` → `/settings/security`), so it
 * has to work for somebody arriving mid-incident: the page loads the factor status first, and every panel
 * renders from the server's answer rather than from anything the browser remembers.
 */
export default async function SecuritySettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ connected?: string; oauth?: string }>;
}) {
  const { connected: justConnected, oauth } = await searchParams;
  const t = await getT();
  let status: MfaStatus | null = null;
  let passkeys: PasskeyView[] = [];
  let phone: PhoneStatus | null = null;
  let connectedAccounts: ConnectedAccountsStatus | null = null;
  let error: string | null = null;
  // Two answers to one question — `/auth/mfa` and `/meta/config` derive it identically — and both must say yes
  // before a passkey control is drawn.
  const passkeysCapable = await webauthnAvailable();

  try {
    status = await api<MfaStatus>('/api/v1/auth/mfa');
    if (status.webauthnAvailable && passkeysCapable) {
      passkeys = await api<PasskeyView[]>('/api/v1/auth/webauthn/credentials');
    }
    phone = await api<PhoneStatus>('/api/v1/auth/contact/phone');
    connectedAccounts = await api<ConnectedAccountsStatus>('/api/v1/auth/oauth');
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : t('security.loadError');
  }

  const factors = {
    code: Boolean(status?.totpEnrolled) || (status?.recoveryCodesRemaining ?? 0) > 0,
    passkey: Boolean(status?.webauthnAvailable) && passkeysCapable && passkeys.length > 0,
  };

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

      {error || !status ? (
        <div role="alert" className="nx-card p-24">
          <p className="text-sm text-text">{error ?? t('security.loadError')}</p>
          <Link href="/settings/security" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : (
        <>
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

          <PasswordPanel />
          <TotpPanel
            enrolled={status.totpEnrolled}
            recoveryCodesRemaining={status.recoveryCodesRemaining}
            factors={factors}
          />
          {status.webauthnAvailable && passkeysCapable ? (
            <PasskeysPanel passkeys={passkeys} factors={factors} />
          ) : (
            <section className="nx-card p-16">
              <h2 className="text-base font-semibold">{t('security.passkeys.heading')}</h2>
              <p className="mt-4 text-xs text-text-muted">{t('security.passkeysUnavailable')}</p>
            </section>
          )}
          <EmailPanel factors={factors} />
          {phone ? <PhonePanel status={phone} factors={factors} /> : null}
          {connectedAccounts ? (
            <ConnectedAccountsPanel
              status={connectedAccounts}
              factors={factors}
              notice={
                justConnected === 'google' || justConnected === 'apple'
                  ? t('security.connected.justConnected', {
                      provider: justConnected === 'google' ? 'Google' : 'Apple',
                    })
                  : oauthErrorMessage(oauth)
              }
            />
          ) : null}
        </>
      )}
    </div>
  );
}
