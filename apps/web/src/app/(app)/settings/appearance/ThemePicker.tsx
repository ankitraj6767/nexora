'use client';

import { useEffect, useRef, useState } from 'react';
import type { Theme } from '@/lib/theme';
import { saveDevicePreference } from '@/lib/device-preference-client';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';

const OPTIONS: { value: Theme; label: MessageKey; description: MessageKey }[] = [
  {
    value: 'system',
    label: 'settings.appearancePage.system',
    description: 'settings.appearancePage.systemDesc',
  },
  {
    value: 'light',
    label: 'settings.appearancePage.light',
    description: 'settings.appearancePage.lightDesc',
  },
  {
    value: 'dark',
    label: 'settings.appearancePage.dark',
    description: 'settings.appearancePage.darkDesc',
  },
];

type Trial = { html: HTMLElement; before: string | null; applied: string | null };
function restoreTrial(trial: Trial) {
  if (
    document.documentElement !== trial.html ||
    trial.html.getAttribute('data-theme') !== trial.applied
  )
    return;
  if (trial.before === null) trial.html.removeAttribute('data-theme');
  else trial.html.setAttribute('data-theme', trial.before);
}

export function ThemePicker({ initial }: { initial: Theme }) {
  const t = useT();
  const [theme, setTheme] = useState<Theme>(initial);
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<'saved' | 'review' | null>(null);
  const mounted = useRef(false);
  const locked = useRef(false);
  const retired = useRef(false);
  const trial = useRef<Trial | null>(null);
  useEffect(() => {
    mounted.current = true;
    setReady(true);
    return () => {
      mounted.current = false;
      if (trial.current) restoreTrial(trial.current);
      trial.current = null;
    };
  }, []);

  const choose = async (next: Theme) => {
    if (!mounted.current || locked.current || retired.current || next === theme) return;
    locked.current = true;
    const previous = theme;
    const html = document.documentElement;
    const applied = next === 'system' ? null : next;
    const attempt = { html, before: html.getAttribute('data-theme'), applied };
    trial.current = attempt;
    setTheme(next);
    setOutcome(null);
    setPending(true);
    if (applied === null) html.removeAttribute('data-theme');
    else html.setAttribute('data-theme', applied);
    const confirmed = await saveDevicePreference('theme', next);
    if (!mounted.current || trial.current !== attempt) return;
    trial.current = null;
    setPending(false);
    if (!confirmed) {
      retired.current = true;
      restoreTrial(attempt);
      setTheme(previous);
      setOutcome('review');
      return;
    }
    locked.current = false;
    setOutcome('saved');
  };

  return (
    <fieldset className="nx-card p-16" disabled={!ready || pending || outcome === 'review'}>
      <legend className="sr-only">{t('settings.appearancePage.legend')}</legend>
      <div className="space-y-8">
        {OPTIONS.map((option) => (
          <label
            key={option.value}
            className="flex cursor-pointer items-start gap-12 rounded-md p-8 hover:bg-surface-hover"
          >
            <input
              type="radio"
              name="theme"
              value={option.value}
              checked={theme === option.value}
              onChange={() => void choose(option.value)}
              className="nx-focusable mt-2 h-16 w-16 accent-accent"
            />
            <span>
              <span className="block text-sm font-medium text-text">{t(option.label)}</span>
              <span className="block text-xs text-text-muted">{t(option.description)}</span>
            </span>
          </label>
        ))}
      </div>
      <div aria-live="polite">
        {pending ? <p>{t('common.saving')}</p> : null}
        {outcome === 'saved' ? <p>{t('common.saved')}</p> : null}
        {outcome === 'review' ? (
          <p role="alert" className="mt-8 text-sm text-danger">
            {t('settings.devicePreference.unconfirmed')}{' '}
            <a href="/settings/appearance" className="underline">
              {t('settings.devicePreference.reload')}
            </a>
          </p>
        ) : null}
      </div>
    </fieldset>
  );
}
