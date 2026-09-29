import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { readDeviceChallenge } from '@/lib/device-challenge';
import { AuthForm } from '../../AuthForm';
import {
  cancelDeviceVerification,
  completeDeviceVerification,
  resendDeviceCode,
} from '../../actions';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('auth.device.title') };
}

/**
 * New-device verification: the password was right, this browser is not one the account has used, and the API's
 * policy asked for a code sent to the account's verified contact before opening a session (staff always; other
 * accounts without a second factor when their risk score is high). The ticket is in an httpOnly cookie
 * (`lib/device-challenge.ts`); the screen only ever sees the masked destination.
 */
export default async function DeviceVerificationPage() {
  const challenge = await readDeviceChallenge();
  if (!challenge) {
    redirect('/login');
  }
  const t = await getT();
  const where = challenge.destinationHint ?? '';
  const lead =
    challenge.channel === 'SMS'
      ? t('auth.device.leadSms', { destination: where })
      : t('auth.device.leadEmail', { destination: where });

  return (
    <>
      <h1 className="mb-4 text-xl">{t('auth.device.title')}</h1>
      <p className="mb-24 text-sm text-text-muted">{lead}</p>

      <div className="space-y-16">
        <AuthForm
          action={completeDeviceVerification}
          submitLabel={t('common.continue')}
          pendingLabel={t('auth.checking')}
        >
          <div>
            <label className="nx-label" htmlFor="code">
              {t('auth.device.codeLabel')}
            </label>
            <input
              id="code"
              name="code"
              type="text"
              inputMode="numeric"
              pattern="[0-9 ]*"
              className="nx-input text-center text-lg tracking-[0.2em]"
              autoComplete="one-time-code"
              maxLength={8}
              autoFocus
              required
              aria-describedby="device-code-help"
            />
            <p id="device-code-help" className="mt-4 text-xs text-text-muted">
              {t('auth.device.codeHelp')}
            </p>
          </div>
        </AuthForm>

        <AuthForm
          action={resendDeviceCode}
          submitLabel={t('auth.device.resend')}
          pendingLabel={t('auth.device.resending')}
          variant="secondary"
        >
          {null}
        </AuthForm>

        <form action={cancelDeviceVerification}>
          <button type="submit" className="nx-btn-ghost w-full">
            {t('auth.mfa.differentAccount')}
          </button>
        </form>
      </div>
    </>
  );
}
