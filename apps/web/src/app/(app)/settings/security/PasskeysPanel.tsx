'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { absoluteTime, relativeTime } from '@/lib/format';
import { createCredential, describeWebauthnError, webauthnSupported } from '@/lib/webauthn-client';
import { beginPasskeyEnrolment, finishPasskeyEnrolment, removePasskey } from './security-actions';
import { useStepUp, type Factors } from './useStepUp';

export interface PasskeyView {
  id: string;
  label?: string;
  backedUp: boolean;
  userVerificationCapable: boolean;
  createdAt: string;
}

/**
 * Passkeys: add, list, remove.
 *
 * Adding needs only a live session — somebody with no factor yet has nothing to step up *with*. Removing is
 * step-up protected, because that is the direction an attacker holding a session would go.
 */
export function PasskeysPanel({
  passkeys,
  factors,
}: {
  passkeys: PasskeyView[];
  factors: Factors;
}) {
  const router = useRouter();
  const [label, setLabel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const { guard, prompt } = useStepUp(factors);

  const add = () => {
    setError(null);
    setNotice(null);
    if (!webauthnSupported()) {
      setError('This browser does not support passkeys.');
      return;
    }
    startTransition(async () => {
      const begun = await beginPasskeyEnrolment();
      if (!begun.ok || !begun.options) {
        setError(begun.error ?? 'We could not start adding a passkey.');
        return;
      }
      let response: string;
      try {
        response = await createCredential(begun.options);
      } catch (caught) {
        setError(describeWebauthnError(caught));
        return;
      }
      const saved = await finishPasskeyEnrolment(response, label);
      if (!saved.ok) {
        setError(saved.error ?? 'That passkey could not be saved.');
        return;
      }
      setLabel('');
      setNotice('Passkey added. You can use it the next time you sign in.');
      router.refresh();
    });
  };

  const remove = (id: string) => {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await guard(() => removePasskey(id));
      if (!result.ok) {
        setError(result.error ?? 'We could not remove that passkey.');
        return;
      }
      setNotice('Passkey removed.');
      router.refresh();
    });
  };

  return (
    <section aria-labelledby="passkeys-heading" className="nx-card p-16">
      <h2 id="passkeys-heading" className="text-base font-semibold">
        Passkeys
      </h2>
      <p className="mt-4 text-xs text-text-muted">
        Sign in with your fingerprint, face or device PIN. A passkey cannot be phished or reused on
        another site.
      </p>

      {passkeys.length > 0 ? (
        <ul className="mt-12 divide-y divide-border rounded-md border border-border">
          {passkeys.map((passkey) => (
            <li key={passkey.id} className="flex items-center justify-between gap-8 p-12">
              <span className="min-w-0">
                <span className="block truncate text-sm text-text">
                  {passkey.label ?? 'Passkey'}
                </span>
                <span className="block text-xs text-text-muted">
                  Added{' '}
                  <time dateTime={passkey.createdAt} title={absoluteTime(passkey.createdAt)}>
                    {relativeTime(passkey.createdAt)}
                  </time>
                  {passkey.backedUp ? ' · synced' : ''}
                </span>
              </span>
              <button
                type="button"
                className="nx-btn-ghost shrink-0 text-danger"
                onClick={() => remove(passkey.id)}
                disabled={pending}
                aria-label={`Remove ${passkey.label ?? 'passkey'}`}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {prompt}

      <div className="mt-12 flex items-end gap-8">
        <div className="min-w-0 flex-1">
          <label htmlFor="passkey-label" className="nx-label">
            Name <span className="font-normal text-text-muted">(optional)</span>
          </label>
          <input
            id="passkey-label"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            maxLength={120}
            placeholder="e.g. Work laptop"
            className="nx-input"
          />
        </div>
        <button type="button" className="nx-btn-secondary" onClick={add} disabled={pending}>
          <span aria-live="polite">{pending ? 'Waiting…' : 'Add a passkey'}</span>
        </button>
      </div>

      {notice ? (
        <p role="status" className="mt-12 text-sm text-text">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-12 text-sm text-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}
