'use client';

import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { INVITE_EXPIRY_DAYS, INVITE_MAX_USES, type InviteExpiryDays } from '@/lib/invites';
import { createInvite } from './invite-actions';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';

const EXPIRY_LABELS: Record<InviteExpiryDays, MessageKey> = {
  1: 'invites.expiryDay',
  7: 'invites.expiryWeek',
  30: 'invites.expiryMonth',
  90: 'invites.expiryQuarter',
};

/**
 * Mints an invite link and shows it — once.
 *
 * The URL lives only in this component's state. Its parent gets only the invite ID
 * for an independent owner-list read, so dismissing the panel or leaving the page
 * is still the end of the one-time URL.
 */
export function CreateInviteForm({
  owner,
  onCreated,
}: {
  owner: { userId: string; binding: string };
  onCreated?: (inviteId: string) => void;
}) {
  const t = useT();
  const id = useId();
  const urlRef = useRef<HTMLInputElement>(null);
  const [maxUses, setMaxUses] = useState('');
  const [expiry, setExpiry] = useState<'never' | `${InviteExpiryDays}`>('never');
  const [created, setCreated] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const [retired, setRetired] = useState(false);
  const [checkingOwner, setCheckingOwner] = useState(false);
  const lock = useRef(false);
  const retiredRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, [owner.userId, owner.binding]);
  const retire = () => {
    retiredRef.current = true;
    if (!mounted.current) return;
    setCreated(null);
    setCopyStatus(null);
    setRetired(true);
    setError(t('invites.createUnconfirmed'));
  };

  // Hide an already issued URL when the document loses focus. Re-expose it only after
  // a fresh current-owner proof; a later same-route sign-in cannot reuse the old form.
  useEffect(() => {
    if (!created || typeof window.addEventListener !== 'function') return;
    let observing = true;
    let generation = 0;
    const hide = () => {
      generation++;
      setCheckingOwner(true);
    };
    const check = () => {
      const attempt = ++generation;
      setCheckingOwner(true);
      void verifyCurrentStepUpScope(owner.userId, owner.binding)
        .catch(() => null)
        .then((proof) => {
          if (!observing || attempt !== generation || !mounted.current) return;
          if (!proof?.ok) {
            retiredRef.current = true;
            setCreated(null);
            setCopyStatus(null);
            setRetired(true);
            setError(t('invites.createUnconfirmed'));
          }
          setCheckingOwner(false);
        });
    };
    window.addEventListener('blur', hide);
    window.addEventListener('focus', check);
    window.addEventListener('pagehide', hide);
    return () => {
      observing = false;
      window.removeEventListener('blur', hide);
      window.removeEventListener('focus', check);
      window.removeEventListener('pagehide', hide);
    };
  }, [created, owner.userId, owner.binding, t]);

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (lock.current || retiredRef.current || created) return;
    setError(null);
    setCopyStatus(null);

    const trimmed = maxUses.trim();
    const uses = trimmed === '' ? undefined : Number(trimmed);
    if (uses !== undefined && (!Number.isInteger(uses) || uses < 1 || uses > INVITE_MAX_USES)) {
      setError(t('invites.maxUsesInvalid', { max: INVITE_MAX_USES }));
      return;
    }
    const expiresInDays = expiry === 'never' ? undefined : (Number(expiry) as InviteExpiryDays);

    const path = window.location.pathname + window.location.search;
    const current = () =>
      mounted.current && window.location.pathname + window.location.search === path;
    lock.current = true;
    startTransition(async () => {
      try {
        const result = await createInvite(owner.userId, owner.binding, {
          maxUses: uses,
          expiresInDays,
        });
        if (!current()) return;
        if (result.ok && result.url && result.invite) {
          if (!(await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok) {
            retire();
            return;
          }
          if (!current()) return;
          setCreated(result.url);
          onCreated?.(result.invite.id);
          setMaxUses('');
          setExpiry('never');
          return;
        }
        if (result.code === 'UNCONFIRMED' || result.ok) {
          retire();
          return;
        }
        setError(
          result.code === 'RATE_LIMITED'
            ? t('invites.rateLimited')
            : (result.error ?? t('invites.createFailed')),
        );
      } catch {
        retire();
      } finally {
        lock.current = false;
      }
    });
  };

  const copy = async () => {
    if (!created || checkingOwner || retiredRef.current || lock.current) return;
    const path = window.location.pathname + window.location.search;
    const current = () =>
      mounted.current && window.location.pathname + window.location.search === path;
    lock.current = true;
    try {
      const proof = await verifyCurrentStepUpScope(owner.userId, owner.binding).catch(() => null);
      if (!proof?.ok) {
        retire();
        return;
      }
      if (!current()) return;
      await navigator.clipboard.writeText(created);
      if (current()) setCopyStatus({ tone: 'ok', text: t('common.copied') });
    } catch {
      if (current()) {
        urlRef.current?.select();
        setCopyStatus({ tone: 'error', text: t('invites.copyFailed') });
      }
    } finally {
      lock.current = false;
    }
  };

  return (
    <section aria-labelledby={`${id}-title`} className="nx-card space-y-16 p-16">
      <h2 id={`${id}-title`} className="text-base font-semibold">
        {t('invites.createTitle')}
      </h2>

      {created && checkingOwner ? <p role="status">{t('common.loading')}</p> : null}
      {created && !checkingOwner ? (
        <div
          role="status"
          className="space-y-12 rounded-md border border-success bg-success-subtle p-12"
        >
          <p className="text-sm font-semibold text-text">{t('invites.createdTitle')}</p>
          <p className="text-xs text-text-muted">{t('invites.createdOnce')}</p>
          <div className="flex flex-wrap items-end gap-8">
            <div className="min-w-0 flex-1">
              <label htmlFor={`${id}-url`} className="nx-label">
                {t('invites.linkLabel')}
              </label>
              <input
                ref={urlRef}
                id={`${id}-url`}
                type="text"
                readOnly
                value={created}
                onFocus={(event) => event.currentTarget.select()}
                className="nx-input font-mono text-xs"
                spellCheck={false}
              />
            </div>
            <button
              type="button"
              disabled={retired}
              onClick={copy}
              className="nx-btn-primary px-12 text-sm"
            >
              {t('invites.copyLink')}
            </button>
            <button
              type="button"
              onClick={() => {
                if (lock.current) return;
                setCreated(null);
                setCopyStatus(null);
              }}
              className="nx-btn-ghost px-12 text-sm"
            >
              {t('common.done')}
            </button>
          </div>
          <div aria-live="polite" className="min-h-[1.25rem] text-xs">
            {copyStatus ? (
              <p className={copyStatus.tone === 'ok' ? 'text-success' : 'text-danger'}>
                {copyStatus.text}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      <form onSubmit={submit} className="space-y-12" noValidate>
        <div className="flex flex-wrap gap-16">
          <div className="w-full sm:w-auto sm:flex-1">
            <label htmlFor={`${id}-uses`} className="nx-label">
              {t('invites.maxUses')}
            </label>
            <input
              id={`${id}-uses`}
              type="number"
              disabled={pending || retired || !!created}
              inputMode="numeric"
              min={1}
              max={INVITE_MAX_USES}
              step={1}
              value={maxUses}
              onChange={(event) => setMaxUses(event.target.value)}
              className="nx-input"
              aria-describedby={`${id}-uses-help`}
              aria-invalid={error !== null && maxUses.trim() !== '' ? true : undefined}
            />
            <p id={`${id}-uses-help`} className="mt-4 text-xs text-text-muted">
              {t('invites.maxUsesHelp', { max: INVITE_MAX_USES })}
            </p>
          </div>
          <div className="w-full sm:w-auto sm:flex-1">
            <label htmlFor={`${id}-expiry`} className="nx-label">
              {t('invites.expiry')}
            </label>
            <select
              id={`${id}-expiry`}
              disabled={pending || retired || !!created}
              value={expiry}
              onChange={(event) => setExpiry(event.target.value as typeof expiry)}
              className="nx-input"
            >
              <option value="never">{t('invites.expiryNever')}</option>
              {INVITE_EXPIRY_DAYS.map((days) => (
                <option key={days} value={String(days)}>
                  {t(EXPIRY_LABELS[days])}
                </option>
              ))}
            </select>
          </div>
        </div>

        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}

        {retired ? (
          <a href="/settings/invites" className="nx-btn-secondary">
            {t('invites.reviewLinks')}
          </a>
        ) : null}
        <button
          type="submit"
          disabled={pending || retired || !!created}
          className="nx-btn-primary px-16"
        >
          <span aria-live="polite">{pending ? t('invites.creating') : t('invites.create')}</span>
        </button>
      </form>
    </section>
  );
}
