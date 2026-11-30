'use client';

import { useEffect, useRef, useState, useSyncExternalStore, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { beginPasskeyLogin, finishPasskeyLogin } from '../passkey-login-actions';
import {
  conditionalMediationAvailable,
  getAssertion,
  webauthnSupported,
} from '@/lib/webauthn-client';

/**
 * "Sign in with a passkey" on `/login`: passwordless, with a discoverable credential.
 *
 * Two ways in, one ceremony. The button opens the browser's passkey sheet. Where the browser supports conditional
 * mediation, a quiet request also starts on load, so saved passkeys appear in the username field's autofill
 * (`autocomplete="username webauthn"`, set by the page). Pressing the button aborts that quiet request first — a
 * browser allows one pending `credentials.get` at a time — and asks the server for a fresh challenge, since every
 * challenge is single-use.
 *
 * Rendered only when the server reports `capabilities.passkeySignIn`, and renders nothing until it has confirmed
 * this browser can run a ceremony, so there is never a button that can only fail. Both server calls are Server
 * Actions: the session lands in httpOnly cookies and no token touches this component. On success the action
 * redirects, so the only states here are idle, pending and failed.
 */
/** Browser support does not change while the page is open, so there is nothing to subscribe to. */
const subscribeNever = () => () => {};
const serverSnapshot = () => false;

export function PasskeyLogin() {
  const t = useT();
  // False on the server and during hydration, then the browser's real answer: no mismatch, and no button until
  // the answer is known.
  const supported = useSyncExternalStore(subscribeNever, webauthnSupported, serverSnapshot);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const quiet = useRef<AbortController | null>(null);

  /** A browser's refusal as a sentence. `NotAllowedError` covers cancelled, timed out and no matching key alike. */
  const describe = (caught: unknown): string => {
    if (caught instanceof DOMException) {
      if (caught.name === 'NotAllowedError' || caught.name === 'AbortError') {
        return t('auth.passkeyLogin.cancelled');
      }
      if (caught.name === 'SecurityError') {
        return t('auth.passkeyLogin.wrongAddress');
      }
    }
    return t('auth.passkeyLogin.failed');
  };

  useEffect(() => {
    if (!webauthnSupported()) {
      return;
    }

    const controller = new AbortController();
    quiet.current = controller;
    const isCurrent = () => quiet.current === controller && !controller.signal.aborted;

    void (async () => {
      let response: string;
      try {
        if (!(await conditionalMediationAvailable()) || !isCurrent()) {
          return;
        }
        const begun = await beginPasskeyLogin();
        // Explicit sign-in may have taken ownership while the conditional options were loading.
        if (!begun.ok || !isCurrent()) {
          return;
        }
        response = await getAssertion(begun.options, {
          mediation: 'conditional',
          signal: controller.signal,
        });
      } catch {
        // An aborted, unreachable or dismissed autofill request must not interrupt ordinary sign-in.
        return;
      }
      if (!isCurrent()) {
        return;
      }
      startTransition(async () => {
        const result = await finishPasskeyLogin(response);
        if (isCurrent() && result.error) {
          setError(result.error);
        }
      });
    })();

    return () => {
      controller.abort();
      if (quiet.current === controller) {
        quiet.current = null;
      }
    };
  }, []);

  if (!supported) {
    return null;
  }

  const run = () => {
    setError(null);
    quiet.current?.abort();
    quiet.current = null;
    startTransition(async () => {
      const begun = await beginPasskeyLogin();
      if (!begun.ok) {
        setError(begun.error);
        return;
      }
      let response: string;
      try {
        response = await getAssertion(begun.options);
      } catch (caught) {
        setError(describe(caught));
        return;
      }
      const result = await finishPasskeyLogin(response);
      if (result.error) {
        setError(result.error);
      }
    });
  };

  return (
    <div className="mt-8 space-y-8">
      {error ? (
        <div
          role="alert"
          className="rounded-md border border-danger bg-danger-subtle px-12 py-8 text-sm text-text"
        >
          {error}
        </div>
      ) : null}
      <button
        type="button"
        onClick={run}
        disabled={pending}
        aria-busy={pending}
        className="nx-btn-secondary w-full"
      >
        <span aria-live="polite">
          {pending ? t('auth.passkeyLogin.waiting') : t('auth.passkeyLogin.button')}
        </span>
      </button>
    </div>
  );
}
