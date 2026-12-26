'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { checkHandle, changeHandle, type ChangeResult } from './handle-actions';
import { handleShape, normaliseHandle, type Availability, type Changed } from './handle-receipts';

const failureMessage: Record<Exclude<ChangeResult['kind'], 'changed'>, MessageKey> = {
  invalid: 'settings.handleEditor.rules',
  stale: 'settings.handleEditor.stale',
  unavailable: 'settings.handleEditor.unavailable',
  refused: 'settings.handleEditor.refused',
  rateLimited: 'settings.handleEditor.rateLimited',
  unconfirmed: 'settings.handleEditor.unconfirmed',
};

export function HandleEditor({ userId, currentHandle }: { userId: string; currentHandle: string }) {
  const t = useT();
  const { formatLocale } = useLocale();
  const router = useRouter();
  const inputId = useId();
  const statusId = useId();
  const titleId = useId();
  const [draft, setDraft] = useState(currentHandle);
  const [checked, setChecked] = useState<{ base: string; receipt: Availability } | null>(null);
  const [confirmed, setConfirmed] = useState<Changed | null>(null);
  const [failure, setFailure] = useState<Exclude<ChangeResult['kind'], 'changed'> | null>(null);
  const [busy, setBusy] = useState<'check' | 'change' | null>(null);
  const [locked, setLocked] = useState(false);
  const pending = useRef(false);
  const generation = useRef(0);
  const mounted = useRef(false);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    mounted.current = true;
    setReady(true);
    return () => {
      mounted.current = false;
    };
  }, []);

  const current = currentHandle === confirmed?.previousHandle ? confirmed.handle : currentHandle;
  const wanted = normaliseHandle(draft);
  const receipt =
    checked?.base === current && checked.receipt.handle === wanted ? checked.receipt : null;
  const valid = handleShape.test(wanted) && wanted !== current;
  const cooldown = receipt?.nextChangeAt && Date.parse(receipt.nextChangeAt) > Date.now();
  const canChange = ready && valid && receipt?.available && !cooldown && !busy && !locked;
  const date = (instant: string) =>
    new Intl.DateTimeFormat(formatLocale, { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(instant),
    );

  function edit(value: string) {
    if (!mounted.current) return;
    generation.current++;
    setDraft(value);
    setChecked(null);
    setFailure(null);
  }

  async function check() {
    if (!mounted.current || pending.current || !valid || locked) return;
    pending.current = true;
    const version = ++generation.current;
    setBusy('check');
    setChecked(null);
    setFailure(null);
    try {
      const result = await checkHandle(userId, current, wanted);
      if (!mounted.current || generation.current !== version) return;
      if (result.kind === 'checked') setChecked({ base: current, receipt: result.availability });
      else {
        setFailure(result.kind);
        if (result.kind === 'stale') setLocked(true);
      }
    } catch {
      if (mounted.current && generation.current === version) setFailure('unavailable');
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(null);
    }
  }

  async function save() {
    if (!mounted.current || pending.current || !canChange) return;
    pending.current = true;
    const version = ++generation.current;
    setBusy('change');
    setFailure(null);
    setChecked(null);
    try {
      const result = await changeHandle(userId, current, wanted);
      if (!mounted.current || generation.current !== version) return;
      if (result.kind === 'changed') {
        setConfirmed(result.receipt);
        setDraft(result.receipt.handle);
        router.refresh();
      } else {
        setFailure(result.kind);
        if (result.kind === 'stale' || result.kind === 'unconfirmed') setLocked(true);
      }
    } catch {
      if (mounted.current && generation.current === version) {
        setFailure('unconfirmed');
        setLocked(true);
      }
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(null);
    }
  }

  return (
    <section aria-labelledby={titleId} className="nx-card space-y-12 p-16">
      <h2 id={titleId} className="text-base font-semibold text-text">
        {t('settings.handleEditor.title')}
      </h2>
      <p className="text-sm text-text-muted">
        {t('settings.handleEditor.current', { handle: current })}
      </p>
      <p className="text-sm text-text-muted">{t('settings.handleEditor.consequence')}</p>
      <label htmlFor={inputId} className="nx-label">
        {t('settings.handleEditor.input')}
      </label>
      <input
        id={inputId}
        className="nx-input"
        value={draft}
        onChange={(event) => edit(event.currentTarget.value)}
        disabled={!ready || busy === 'change' || locked}
        maxLength={25}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        aria-describedby={statusId}
      />
      <p className="text-xs text-text-muted">{t('settings.handleEditor.rules')}</p>
      <div className="flex flex-wrap gap-8">
        <button
          type="button"
          className="nx-btn-secondary"
          disabled={!ready || !valid || Boolean(busy) || locked}
          onClick={check}
        >
          {busy === 'check'
            ? t('settings.handleEditor.checking')
            : t('settings.handleEditor.check')}
        </button>
        <button type="button" className="nx-btn-primary" disabled={!canChange} onClick={save}>
          {busy === 'change' ? t('common.saving') : t('settings.handleEditor.save')}
        </button>
      </div>
      <div id={statusId} role="status" className="space-y-4 text-sm text-text-muted">
        {confirmed?.handle === current && wanted === current && (
          <p>{t('settings.handleEditor.changed', { handle: current })}</p>
        )}
        {confirmed?.handle === current && wanted === current && (
          <p>{t('settings.handleEditor.cooldown', { date: date(confirmed.nextChangeAt) })}</p>
        )}
        {receipt && cooldown && receipt.nextChangeAt && (
          <p>{t('settings.handleEditor.cooldown', { date: date(receipt.nextChangeAt) })}</p>
        )}
        {receipt && !cooldown && (
          <p>
            {t(
              receipt.available
                ? 'settings.handleEditor.available'
                : receipt.reason === 'TAKEN'
                  ? 'settings.handleEditor.taken'
                  : 'settings.handleEditor.rules',
            )}
          </p>
        )}
      </div>
      {receipt && !receipt.available && receipt.suggestions.length > 0 && (
        <div className="flex flex-wrap gap-8">
          {receipt.suggestions.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              className="nx-btn-secondary"
              onClick={() => edit(suggestion)}
            >
              @{suggestion}
            </button>
          ))}
        </div>
      )}
      {failure && (
        <p role="alert" className="text-sm text-danger">
          {t(failureMessage[failure])}
        </p>
      )}
      {locked && (
        <a href="/settings/profile" className="nx-focusable inline-block text-sm underline">
          {t('settings.handleEditor.reload')}
        </a>
      )}
    </section>
  );
}
