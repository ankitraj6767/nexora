import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import { PasswordPanel } from './PasswordPanel';
import { TotpPanel } from './TotpPanel';
import { PasskeysPanel, type PasskeyView } from './PasskeysPanel';
import { EmailPanel } from './EmailPanel';

export const metadata: Metadata = { title: 'Security' };

interface MfaStatus {
  totpEnrolled: boolean;
  recoveryCodesRemaining: number;
  methods: string[];
  webauthnCredentials: number;
  webauthnAvailable: boolean;
}

/**
 * Security: password, second factors, passkeys, email, and a link to devices.
 *
 * Linked from the security-alert and contact-change emails (`AuthMailer` → `/settings/security`), so it
 * has to work for somebody arriving mid-incident: the page loads the factor status first, and every panel
 * renders from the server's answer rather than from anything the browser remembers.
 */
export default async function SecuritySettingsPage() {
  let status: MfaStatus | null = null;
  let passkeys: PasskeyView[] = [];
  let error: string | null = null;

  try {
    status = await api<MfaStatus>('/api/v1/auth/mfa');
    if (status.webauthnAvailable) {
      passkeys = await api<PasskeyView[]>('/api/v1/auth/webauthn/credentials');
    }
  } catch (caught) {
    error =
      caught instanceof ApiError ? caught.message : 'We could not load your security settings.';
  }

  const factors = {
    code: Boolean(status?.totpEnrolled) || (status?.recoveryCodesRemaining ?? 0) > 0,
    passkey: Boolean(status?.webauthnAvailable) && passkeys.length > 0,
  };

  return (
    <div className="space-y-24">
      <div>
        <Link
          href="/settings"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>Settings
        </Link>
        <h1 className="mt-4 text-xl">Security</h1>
      </div>

      {error || !status ? (
        <div role="alert" className="nx-card p-24">
          <p className="text-sm text-text">
            {error ?? 'We could not load your security settings.'}
          </p>
          <Link href="/settings/security" className="nx-btn-secondary mt-16">
            Try again
          </Link>
        </div>
      ) : (
        <>
          <Link
            href="/settings/security/sessions"
            className="nx-card nx-focusable flex items-center justify-between gap-16 p-16 hover:bg-surface-hover"
          >
            <span>
              <span className="block text-sm font-semibold text-text">Where you’re signed in</span>
              <span className="mt-2 block text-xs text-text-muted">
                Devices with access to your account, and recent sign-ins.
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
          {status.webauthnAvailable ? (
            <PasskeysPanel passkeys={passkeys} factors={factors} />
          ) : (
            <section className="nx-card p-16">
              <h2 className="text-base font-semibold">Passkeys</h2>
              <p className="mt-4 text-xs text-text-muted">
                Passkeys are not enabled on this server yet.
              </p>
            </section>
          )}
          <EmailPanel factors={factors} />

          <p className="text-xs text-text-subtle">
            Phone numbers cannot be added yet — sign-in by SMS is not available.
          </p>
        </>
      )}
    </div>
  );
}
