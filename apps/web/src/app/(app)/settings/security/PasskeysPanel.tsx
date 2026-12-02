'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { absoluteTime, relativeTime } from '@/lib/format';
import { createCredential, describeWebauthnError, webauthnSupported } from '@/lib/webauthn-client';
import { beginPasskeyEnrolment, finishPasskeyEnrolment, removePasskey } from './security-actions';
import { useStepUp, type Factors } from './useStepUp';
import { useT } from '@/i18n/client';

export interface PasskeyView {
  id: string;
  label?: string | null;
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
  const t = useT();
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
      setError(t('security.noPasskeySupport'));
      return;
    }
    startTransition(async () => {
      const begun = await beginPasskeyEnrolment();
      if (!begun.ok || !begun.options) {
        setError(begun.error ?? t('security.passkeys.startError'));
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
        setError(saved.error ?? t('security.passkeys.saveError'));
        return;
      }
      setLabel('');
      setNotice(t('security.passkeys.added'));
      router.refresh();
    });
  };

  const remove = (id: string) => {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await guard(() => removePasskey(id));
      if (!result.ok) {
        setError(result.error ?? t('security.passkeys.removeError'));
        return;
      }
      setNotice(t('security.passkeys.removed'));
      router.refresh();
    });
  };

  return (
    <section aria-labelledby="passkeys-heading" className="nx-card p-16">
      <h2 id="passkeys-heading" className="text-base font-semibold">
        {t('security.passkeys.heading')}
      </h2>
      <p className="mt-4 text-xs text-text-muted">{t('security.passkeys.lead')}</p>

      {passkeys.length > 0 ? (
        <ul className="mt-12 divide-y divide-border rounded-md border border-border">
          {passkeys.map((passkey) => (
            <li key={passkey.id} className="flex items-center justify-between gap-8 p-12">
              <span className="min-w-0">
                <span className="block truncate text-sm text-text">
                  {passkey.label ?? t('security.passkeys.fallbackName')}
                </span>
                <span className="block text-xs text-text-muted">
                  {t('security.passkeys.addedAt')}{' '}
                  <time dateTime={passkey.createdAt} title={absoluteTime(passkey.createdAt)}>
                    {relativeTime(passkey.createdAt)}
                  </time>
                  {passkey.backedUp ? ` · ${t('security.passkeys.synced')}` : ''}
                </span>
              </span>
              <button
                type="button"
                className="nx-btn-ghost shrink-0 text-danger"
                onClick={() => remove(passkey.id)}
                disabled={pending}
                aria-label={
                  passkey.label
                    ? t('security.passkeys.removeNamed', { name: passkey.label })
                    : t('security.passkeys.removeUnnamed')
                }
              >
                {t('common.remove')}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {prompt}

      <div className="mt-12 flex items-end gap-8">
        <div className="min-w-0 flex-1">
          <label htmlFor="passkey-label" className="nx-label">
            {t('auth.name')}{' '}
            <span className="font-normal text-text-muted">{t('security.passkeys.optional')}</span>
          </label>
          <input
            id="passkey-label"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            maxLength={120}
            placeholder={t('security.passkeys.placeholder')}
            className="nx-input"
          />
        </div>
        <button type="button" className="nx-btn-secondary" onClick={add} disabled={pending}>
          <span aria-live="polite">
            {pending ? t('security.passkeys.waiting') : t('security.passkeys.add')}
          </span>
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
