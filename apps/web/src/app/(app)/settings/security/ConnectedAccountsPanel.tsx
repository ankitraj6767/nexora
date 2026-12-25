'use client';

import { useRef, useState, useTransition } from 'react';
import { beginConnect, disconnect } from './security-actions';
import { useStepUp, type Factors } from './useStepUp';
import { useT } from '@/i18n/client';

type Provider = 'google' | 'apple';

export interface ConnectedAccountsStatus {
  /** What this server offers, upper-case as the API returns it. */
  providers: string[];
  connected: { provider: string; email?: string | null; linkedAt: string }[];
  confirmWith: 'password' | 'step-up';
  hasPassword: boolean;
}

const NAMES: Record<Provider, string> = { google: 'Google', apple: 'Apple' };

/**
 * Google and Apple accounts that can sign in to this one.
 *
 * Connecting leaves the page for the provider and comes back to `/settings/security?connected=<provider>`, so the
 * confirmation (password, or a step-up for an account with a second factor) is collected before leaving.
 */
export function ConnectedAccountsPanel({
  status,
  factors,
  notice: initialNotice,
}: {
  status: ConnectedAccountsStatus;
  factors: Factors;
  notice: string | null;
}) {
  const t = useT();
  const [active, setActive] = useState<{
    provider: Provider;
    action: 'connect' | 'disconnect';
    previousLink?: string;
  } | null>(null);
  const [unlinked, setUnlinked] = useState<Partial<Record<Provider, string>>>({});
  const [uncertain, setUncertain] = useState<Provider | null>(null);
  const lock = useRef(false);
  const identity = (row: ConnectedAccountsStatus['connected'][number]) =>
    JSON.stringify([row.provider.toLowerCase(), row.linkedAt, row.email ?? null]);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(initialNotice);
  const [pending, startTransition] = useTransition();
  const { guard, prompt } = useStepUp(factors);
  const needsPassword = status.confirmWith === 'password';

  const offered = status.providers
    .map((value) => value.toLowerCase())
    .filter((value): value is Provider => value === 'google' || value === 'apple');
  if (offered.length === 0 && status.connected.length === 0) {
    return null;
  }

  const connectedFor = (provider: Provider) => {
    const row = status.connected.find((entry) => entry.provider.toLowerCase() === provider);
    return row && unlinked[provider] !== identity(row) ? row : undefined;
  };

  const reset = () => {
    setActive(null);
    setPassword('');
    setError(null);
  };

  const run = () => {
    if (!active || lock.current || uncertain === active.provider) return;
    const decision = active;
    lock.current = true;
    setError(null);
    startTransition(async () => {
      let retainLock = false;
      try {
        const secret = needsPassword ? password : undefined;
        if (decision.action === 'connect') {
          const result = await guard(() => beginConnect(decision.provider, secret));
          if (!result.ok || !result.url) {
            setError(result.error ?? t('security.connected.startError'));
            return;
          }
          window.location.assign(result.url);
          return;
        }
        const row = connectedFor(decision.provider);
        if (!row || identity(row) !== decision.previousLink) {
          setError(t('security.connected.disconnectError'));
          return;
        }
        const result = await guard(() => disconnect(decision.provider, secret));
        if (!result.ok) {
          if (result.code === 'UNLINK_UNCONFIRMED') {
            setUncertain(decision.provider);
            retainLock = true;
          } else setError(result.error ?? t('security.connected.disconnectError'));
          return;
        }
        // The receipt covers this exact old provider/link, not a newly relinked identity.
        // An equivalent stale server snapshot cannot undo the known unlink.
        setUnlinked((previous) => ({ ...previous, [decision.provider]: identity(row) }));
        reset();
        setNotice(t('security.connected.disconnected', { provider: NAMES[decision.provider] }));
      } catch {
        if (decision.action === 'disconnect') {
          setUncertain(decision.provider);
          retainLock = true;
        } else setError(t('security.connected.startError'));
      } finally {
        if (!retainLock) lock.current = false;
      }
    });
  };

  const providers: Provider[] = Array.from(
    new Set<Provider>([
      ...offered,
      ...status.connected
        .map((row) => row.provider.toLowerCase())
        .filter((value): value is Provider => value === 'google' || value === 'apple'),
    ]),
  );

  return (
    <section aria-labelledby="connected-heading" className="nx-card p-16">
      <h2 id="connected-heading" className="text-base font-semibold">
        {t('security.connected.heading')}
      </h2>
      <p className="mt-4 text-xs text-text-muted">{t('security.connected.lead')}</p>
      {notice ? (
        <p role="status" className="mt-12 text-sm text-text">
          {notice}
        </p>
      ) : null}

      <ul className="mt-12 divide-y divide-border">
        {providers.map((provider) => {
          const row = connectedFor(provider);
          const canConnect = offered.includes(provider);
          return (
            <li key={provider} className="flex items-center justify-between gap-12 py-8">
              <span>
                <span className="block text-sm font-medium text-text">{NAMES[provider]}</span>
                <span
                  className="block text-xs text-text-muted"
                  data-testid={`connected-${provider}`}
                >
                  {row
                    ? row.email
                      ? t('security.connected.connectedAs', { email: row.email })
                      : t('security.connected.connected')
                    : t('security.connected.notConnected')}
                </span>
              </span>
              {row ? (
                <button
                  type="button"
                  className="nx-btn-ghost"
                  disabled={pending || uncertain !== null}
                  onClick={() => {
                    setActive({ provider, action: 'disconnect', previousLink: identity(row) });
                    setNotice(null);
                  }}
                >
                  {t('security.connected.disconnect')}
                </button>
              ) : canConnect ? (
                <button
                  type="button"
                  className="nx-btn-secondary"
                  disabled={pending || uncertain !== null}
                  onClick={() => {
                    setActive({ provider, action: 'connect' });
                    setNotice(null);
                  }}
                >
                  {t('security.connected.connect')}
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>

      {uncertain !== null ? (
        <div role="alert" className="mt-12 space-y-8 text-sm text-danger">
          <p>{t('security.connected.disconnectUnconfirmed')}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="nx-btn-secondary"
          >
            {t('security.totp.reloadSettings')}
          </button>
        </div>
      ) : null}

      {active && uncertain === null ? (
        <div className="mt-12 space-y-12">
          <p className="text-sm text-text">
            {active.action === 'connect'
              ? t('security.connected.confirmConnect', { provider: NAMES[active.provider] })
              : t('security.connected.confirmDisconnect', { provider: NAMES[active.provider] })}
          </p>
          {needsPassword ? (
            <div>
              <label htmlFor="connected-password" className="nx-label">
                {t('security.currentPassword')}
              </label>
              <input
                id="connected-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className="nx-input"
              />
            </div>
          ) : null}
          {prompt}
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          <div className="flex gap-8">
            <button type="button" className="nx-btn-secondary" disabled={pending} onClick={reset}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className={active.action === 'connect' ? 'nx-btn-primary' : 'nx-btn-danger'}
              disabled={pending || (needsPassword && !password)}
              onClick={run}
            >
              <span aria-live="polite">
                {pending
                  ? t('security.connected.working')
                  : active.action === 'connect'
                    ? t('security.connected.continueTo', { provider: NAMES[active.provider] })
                    : t('security.connected.disconnect')}
              </span>
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
