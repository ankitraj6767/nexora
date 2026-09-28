'use client';

import { useState, useTransition } from 'react';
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
  } | null>(null);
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

  const connectedFor = (provider: Provider) =>
    status.connected.find((row) => row.provider.toLowerCase() === provider);

  const reset = () => {
    setActive(null);
    setPassword('');
    setError(null);
  };

  const run = () => {
    if (!active) {
      return;
    }
    setError(null);
    startTransition(async () => {
      const secret = needsPassword ? password : undefined;
      if (active.action === 'connect') {
        const result = await guard(() => beginConnect(active.provider, secret));
        if (!result.ok || !result.url) {
          setError(result.error ?? t('security.connected.startError'));
          return;
        }
        window.location.assign(result.url);
        return;
      }
      const result = await guard(() => disconnect(active.provider, secret));
      if (!result.ok) {
        setError(result.error ?? t('security.connected.disconnectError'));
        return;
      }
      reset();
      setNotice(t('security.connected.disconnected', { provider: NAMES[active.provider] }));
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
                  onClick={() => {
                    setActive({ provider, action: 'disconnect' });
                    setNotice(null);
                  }}
                >
                  {t('security.connected.disconnect')}
                </button>
              ) : canConnect ? (
                <button
                  type="button"
                  className="nx-btn-secondary"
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

      {active ? (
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
