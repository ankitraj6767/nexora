'use client';

import { useId, useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { INVITE_EXPIRY_DAYS, INVITE_MAX_USES, type InviteExpiryDays } from '@/lib/invites';
import { createInvite } from './invite-actions';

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
export function CreateInviteForm({ onCreated }: { onCreated?: (inviteId: string) => void }) {
  const t = useT();
  const id = useId();
  const urlRef = useRef<HTMLInputElement>(null);
  const [maxUses, setMaxUses] = useState('');
  const [expiry, setExpiry] = useState<'never' | `${InviteExpiryDays}`>('never');
  const [created, setCreated] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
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
    startTransition(async () => {
      const result = await createInvite({ maxUses: uses, expiresInDays });
      if (window.location.pathname + window.location.search !== path) return;
      if (result.ok && result.url) {
        setCreated(result.url);
        if (result.invite) onCreated?.(result.invite.id);
        setMaxUses('');
        setExpiry('never');
        return;
      }
      setError(
        result.code === 'RATE_LIMITED'
          ? t('invites.rateLimited')
          : (result.error ?? t('invites.createFailed')),
      );
    });
  };

  const copy = async () => {
    if (!created) {
      return;
    }
    try {
      await navigator.clipboard.writeText(created);
      setCopyStatus({ tone: 'ok', text: t('common.copied') });
    } catch {
      // Clipboard access can be refused (permissions, an insecure origin). Selecting the text leaves the
      // reader one keystroke from copying it themselves.
      urlRef.current?.select();
      setCopyStatus({ tone: 'error', text: t('invites.copyFailed') });
    }
  };

  return (
    <section aria-labelledby={`${id}-title`} className="nx-card space-y-16 p-16">
      <h2 id={`${id}-title`} className="text-base font-semibold">
        {t('invites.createTitle')}
      </h2>

      {created ? (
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
            <button type="button" onClick={copy} className="nx-btn-primary px-12 text-sm">
              {t('invites.copyLink')}
            </button>
            <button
              type="button"
              onClick={() => {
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

        <button type="submit" disabled={pending} className="nx-btn-primary px-16">
          <span aria-live="polite">{pending ? t('invites.creating') : t('invites.create')}</span>
        </button>
      </form>
    </section>
  );
}
