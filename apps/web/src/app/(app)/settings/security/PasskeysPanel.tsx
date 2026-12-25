'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import type { ActionResult } from '../../actions';
import { useRouter } from 'next/navigation';
import { absoluteTime, relativeTime } from '@/lib/format';
import { createCredential, describeWebauthnError, webauthnSupported } from '@/lib/webauthn-client';
import { beginPasskeyEnrolment, finishPasskeyEnrolment, removePasskey } from './passkey-actions';
import { emailUuid, singleEmailAttempt } from './email-receipts';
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
  userId,
  binding,
  passkeys,
  factors,
}: {
  userId: string;
  binding: string;
  passkeys: PasskeyView[];
  factors: Factors;
}) {
  const t = useT();
  const router = useRouter();
  const [label, setLabel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [locked, setLocked] = useState(false);
  const [removal, setRemoval] = useState<string | null>(null);
  const [removedSnapshot, setRemovedSnapshot] = useState<{
    source: PasskeyView[];
    ids: string[];
  } | null>(null);
  const visiblePasskeys =
    passkeys === removedSnapshot?.source
      ? passkeys.filter((passkey) => !removedSnapshot.ids.includes(passkey.id))
      : passkeys;

  const dispatched = useRef(false);
  const mounted = useRef(true);
  const generation = useRef(0);
  const { guard, prompt } = useStepUp(factors);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const report = (result: ActionResult, fallback: string) => {
    switch (result.code) {
      case 'PASSKEY_OWNER_STALE':
        setError(t('security.passkeys.ownerStale'));
        setLocked(true);
        break;
      case 'PASSKEY_READ_UNAVAILABLE':
        setError(t('security.loadError'));
        break;
      case 'PASSKEY_BEGIN_UNCONFIRMED':
        setError(t('security.passkeys.beginUnconfirmed'));
        setLocked(true);
        break;
      case 'PASSKEY_SAVE_UNCONFIRMED':
        setError(t('security.passkeys.saveUnconfirmed'));
        setLocked(true);
        break;
      case 'PASSKEY_REMOVE_UNCONFIRMED':
        setError(t('security.passkeys.removeUnconfirmed'));
        setLocked(true);
        break;
      default:
        setError(result.error ?? fallback);
    }
  };

  const add = () => {
    if (dispatched.current || locked || removal) return;
    setError(null);
    setNotice(null);
    if (!webauthnSupported()) {
      setError(t('security.noPasskeySupport'));
      return;
    }
    dispatched.current = true;
    const version = ++generation.current;
    const origin = window.location.href;
    const current = () =>
      mounted.current && generation.current === version && origin === window.location.href;
    const frozenLabel = label.trim();
    const previousIds = new Set(passkeys.map((passkey) => passkey.id));
    startTransition(async () => {
      let uncertain = 'PASSKEY_BEGIN_UNCONFIRMED';
      try {
        const begun = await beginPasskeyEnrolment(userId, binding);
        if (!current()) {
          if (mounted.current && generation.current === version)
            report({ ok: false, code: uncertain }, t('security.passkeys.startError'));
          return;
        }
        if (!begun.ok) {
          report(begun, t('security.passkeys.startError'));
          return;
        }
        if (!begun.options) {
          report({ ok: false, code: uncertain }, t('security.passkeys.startError'));
          return;
        }
        let response: string;
        try {
          response = await createCredential(begun.options);
        } catch (caught) {
          if (current()) setError(describeWebauthnError(caught));
          return;
        }
        if (!current()) {
          if (mounted.current && generation.current === version)
            report({ ok: false, code: 'PASSKEY_OWNER_STALE' }, t('security.passkeys.saveError'));
          return;
        }
        uncertain = 'PASSKEY_SAVE_UNCONFIRMED';
        const saved = await finishPasskeyEnrolment(
          userId,
          binding,
          begun.options.challenge,
          response,
          frozenLabel,
        );
        if (!current()) {
          if (mounted.current && generation.current === version)
            report({ ok: false, code: uncertain }, t('security.passkeys.saveError'));
          return;
        }
        if (!saved.ok) {
          report(saved, t('security.passkeys.saveError'));
          return;
        }
        if (
          typeof saved.credentialId !== 'string' ||
          !emailUuid.test(saved.credentialId) ||
          previousIds.has(saved.credentialId)
        ) {
          report({ ok: false, code: uncertain }, t('security.passkeys.saveError'));
          return;
        }
        setLabel('');
        setNotice(t('security.passkeys.added'));
        router.refresh();
      } catch {
        if (mounted.current && generation.current === version)
          report({ ok: false, code: uncertain }, t('security.passkeys.saveError'));
      } finally {
        dispatched.current = false;
      }
    });
  };

  const remove = () => {
    if (
      !removal ||
      dispatched.current ||
      locked ||
      !visiblePasskeys.some((passkey) => passkey.id === removal)
    )
      return;
    const target = removal;
    dispatched.current = true;
    const version = ++generation.current;
    const origin = window.location.href;
    const current = () =>
      mounted.current && generation.current === version && origin === window.location.href;
    const run = singleEmailAttempt(() => removePasskey(userId, binding, target), current, {
      ok: false,
      code: 'PASSKEY_OWNER_STALE',
    });
    setError(null);
    setNotice(null);
    startTransition(async () => {
      try {
        const result = await guard(run);
        if (!current()) {
          if (mounted.current && generation.current === version)
            report(
              { ok: false, code: 'PASSKEY_REMOVE_UNCONFIRMED' },
              t('security.passkeys.removeError'),
            );
          return;
        }
        if (!result.ok) {
          report(result, t('security.passkeys.removeError'));
          return;
        }
        setRemoval(null);
        setRemovedSnapshot({
          source: passkeys,
          ids: [...(removedSnapshot?.source === passkeys ? removedSnapshot.ids : []), target],
        });
        setNotice(t('security.passkeys.removed'));
        router.refresh();
      } catch {
        if (mounted.current && generation.current === version)
          report(
            { ok: false, code: 'PASSKEY_REMOVE_UNCONFIRMED' },
            t('security.passkeys.removeError'),
          );
      } finally {
        dispatched.current = false;
      }
    });
  };

  return (
    <section aria-labelledby="passkeys-heading" className="nx-card p-16">
      <h2 id="passkeys-heading" className="text-base font-semibold">
        {t('security.passkeys.heading')}
      </h2>
      <p className="mt-4 text-xs text-text-muted">{t('security.passkeys.lead')}</p>

      {visiblePasskeys.length > 0 ? (
        <ul className="mt-12 divide-y divide-border rounded-md border border-border">
          {visiblePasskeys.map((passkey) => (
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
                onClick={() => {
                  if (!dispatched.current && !locked) {
                    setRemoval(passkey.id);
                    setNotice(null);
                    setError(null);
                  }
                }}
                disabled={pending || locked || removal !== null}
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
      {removal && (
        <div className="mt-12 space-y-8 rounded-md border border-border p-12">
          <p className="text-sm text-text">{t('security.passkeys.removeConsequence')}</p>
          <div className="flex flex-wrap gap-8">
            <button
              type="button"
              className="nx-btn-secondary"
              disabled={pending || locked}
              onClick={() => {
                if (!dispatched.current) setRemoval(null);
              }}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="nx-btn-danger"
              disabled={pending || locked}
              onClick={remove}
            >
              {t('security.passkeys.confirmRemove')}
            </button>
          </div>
        </div>
      )}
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
            onChange={(event) => {
              if (!dispatched.current && !locked) setLabel(event.target.value);
            }}
            disabled={pending || locked || removal !== null}
            maxLength={120}
            placeholder={t('security.passkeys.placeholder')}
            className="nx-input"
          />
        </div>
        <button
          type="button"
          className="nx-btn-secondary"
          onClick={add}
          disabled={pending || locked || removal !== null}
        >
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
      {locked && (
        <a href="/settings/security" className="nx-focusable mt-12 inline-block text-sm underline">
          {t('security.passkeys.reload')}
        </a>
      )}
      {error ? (
        <p role="alert" className="mt-12 text-sm text-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}
