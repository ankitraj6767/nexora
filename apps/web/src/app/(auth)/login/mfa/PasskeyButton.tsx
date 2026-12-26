'use client';

import { useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { beginPasskeySignIn, finishPasskeySignIn } from '../../actions';
import { describeWebauthnError, getAssertion, webauthnSupported } from '@/lib/webauthn-client';

/**
 * "Use a passkey". The ticket never reaches this component: both actions attach it server-side.
 *
 * On success `finishPasskeySignIn` redirects, so the only state this renders is idle, pending or failed.
 */
export function PasskeyButton({ primary }: { primary: boolean }) {
  const t = useT();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState(false);
  const retired = useRef(false),
    inFlight = useRef(false);

  const run = () => {
    if (retired.current || inFlight.current) return;
    setError(null);
    if (!webauthnSupported()) {
      setError(t('auth.mfa.noPasskeySupport'));
      return;
    }
    inFlight.current = true;
    startTransition(async () => {
      try {
        const begun = await beginPasskeySignIn();
        if (!begun.ok) {
          setError(begun.error);
          return;
        }
        let response: string;
        try {
          response = await getAssertion(begun.options);
        } catch (caught) {
          setError(describeWebauthnError(caught));
          return;
        }
        const result = await finishPasskeySignIn(response);
        if (result.error) {
          setError(result.error);
          if (result.code === 'LOGIN_REVIEW') {
            retired.current = true;
            setReview(true);
          }
        }
      } finally {
        inFlight.current = false;
      }
    });
  };

  return (
    <div className="space-y-8">
      {error ? (
        <div
          role="alert"
          className="rounded-md border border-danger bg-danger-subtle px-12 py-8 text-sm text-text"
        >
          {error}
        </div>
      ) : null}
      {review ? (
        <a href="/login" className="nx-btn-primary w-full">
          {t('auth.backToSignIn')}
        </a>
      ) : (
        <button
          type="button"
          onClick={run}
          disabled={pending}
          className={`${primary ? 'nx-btn-primary' : 'nx-btn-secondary'} w-full`}
        >
          <span aria-live="polite">
            {pending ? t('auth.mfa.waitingPasskey') : t('auth.mfa.usePasskey')}
          </span>
        </button>
      )}
    </div>
  );
}
