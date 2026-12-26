'use client';

import { useRef, useState } from 'react';
import type { StaffStepUpScope } from '@/lib/staff-step-up-scope';
import {
  staffPasskeySupported,
  getStaffAssertion,
  describeStaffPasskeyError,
} from '@/lib/staff-webauthn';
import { beginHardwareUpgrade, finishHardwareUpgrade } from './hardware-upgrade-actions';
import type { ActionResult } from '@/lib/action-result';

export function HardwareFactorUpgrade({ scope }: { scope: StaffStepUpScope }) {
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, setPending] = useState(false);
  const locked = useRef(false);
  const review = useRef(false);
  async function run() {
    if (locked.current || review.current) return;
    if (!staffPasskeySupported()) {
      setResult({
        error:
          'Passkeys are not available on this browser or console address. Sign out or ask your administrator.',
      });
      return;
    }
    locked.current = true;
    setPending(true);
    setResult(null);
    let navigating = false;
    try {
      const started = await beginHardwareUpgrade(scope);
      if (started.error || !started.success || !started.options) {
        if (started.actionUnconfirmed || !started.error) review.current = true;
        setResult(
          started.error
            ? started
            : {
                actionUnconfirmed: true,
                error: 'The passkey options could not be confirmed. Reload the console.',
              },
        );
        return;
      }
      let assertion: string;
      try {
        assertion = await getStaffAssertion(started.options);
      } catch (error) {
        setResult({ error: describeStaffPasskeyError(error) });
        return;
      }
      const confirmed = await finishHardwareUpgrade(scope, started.options.challenge, assertion);
      if (confirmed.success && !confirmed.actionUnconfirmed) {
        window.location.reload();
        navigating = true;
        return;
      }
      if (confirmed.actionUnconfirmed || !confirmed.error) review.current = true;
      setResult(
        confirmed.error
          ? confirmed
          : {
              actionUnconfirmed: true,
              error: 'The factor receipt could not be confirmed. Reload the console.',
            },
      );
    } catch {
      review.current = true;
      setResult({
        actionUnconfirmed: true,
        error: 'The hardware factor could not be confirmed. Reload the console or sign out.',
      });
    } finally {
      if (!navigating) {
        locked.current = false;
        setPending(false);
      }
    }
  }
  return (
    <div className="mt-16 space-y-8">
      {result?.error ? (
        <p role="alert" className="text-sm text-danger">
          {result.error}
        </p>
      ) : null}
      <button
        type="button"
        className="nx-btn-primary"
        disabled={pending || result?.actionUnconfirmed === true}
        onClick={() => void run()}
      >
        {pending ? 'Checking passkey…' : 'Use registered passkey'}
      </button>
      {result?.actionUnconfirmed ? (
        <button type="button" className="nx-btn-secondary" onClick={() => window.location.reload()}>
          Reload console
        </button>
      ) : null}
    </div>
  );
}
