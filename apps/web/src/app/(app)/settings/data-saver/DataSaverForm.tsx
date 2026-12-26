'use client';

import { useEffect, useRef, useState } from 'react';
import type { DataSaverChoice } from '@/lib/data-saver';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { saveDevicePreference } from '@/lib/device-preference-client';

const OPTIONS: { value: DataSaverChoice; label: MessageKey; description: MessageKey }[] = [
  { value: 'system', label: 'dataSaver.system', description: 'dataSaver.systemDesc' },
  { value: 'on', label: 'dataSaver.on', description: 'dataSaver.onDesc' },
  { value: 'off', label: 'dataSaver.off', description: 'dataSaver.offDesc' },
];

/**
 * The three device-local choices. Apply the current provider only after cookie confirmation and document reload.
 */
export function DataSaverForm({
  initial,
  browserAsks,
}: {
  initial: DataSaverChoice;
  /** Whether this request carried `Save-Data: on`, so "Follow my browser" can say what it currently means. */
  browserAsks: boolean;
}) {
  const t = useT();
  const [choice, setChoice] = useState(initial);
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<'review' | 'savedReload' | null>(null);
  const mounted = useRef(false);
  const locked = useRef(false);
  useEffect(() => {
    mounted.current = true;
    setReady(true);
    return () => {
      mounted.current = false;
    };
  }, []);

  const choose = async (value: DataSaverChoice) => {
    if (!mounted.current || locked.current || value === choice) return;
    locked.current = true;
    const previous = choice;
    const pathname = window.location.pathname;
    setChoice(value);
    setPending(true);
    const confirmed = await saveDevicePreference('dataSaver', value);
    if (!mounted.current || window.location.pathname !== pathname) return;
    setPending(false);
    if (!confirmed) {
      setChoice(previous);
      setOutcome('review');
      return;
    }
    // Cookie was confirmed; only an ordinary document navigation can reinitialize the root provider.
    setOutcome('savedReload');
    try {
      window.location.reload();
    } catch {
      /* The confirmed choice remains; offer explicit reload. */
    }
  };

  return (
    <div className="space-y-16">
      <fieldset className="nx-card p-16" disabled={!ready || pending || outcome !== null}>
        <legend className="float-start mb-8 w-full text-base font-semibold text-text">
          {t('dataSaver.legend')}
        </legend>
        <div className="clear-both space-y-8">
          {OPTIONS.map((option) => (
            <label
              key={option.value}
              className="flex cursor-pointer items-start gap-12 rounded-md p-8 hover:bg-surface-hover"
            >
              <input
                type="radio"
                name="dataSaver"
                value={option.value}
                checked={choice === option.value}
                onChange={() => void choose(option.value)}
                className="nx-focusable mt-2 h-16 w-16 accent-accent"
              />
              <span>
                <span className="block text-sm font-medium text-text">{t(option.label)}</span>
                <span className="block text-xs text-text-muted">{t(option.description)}</span>
                {option.value === 'system' ? (
                  <span className="mt-2 block text-xs text-text-subtle">
                    {browserAsks ? t('dataSaver.browserOn') : t('dataSaver.browserOff')}
                  </span>
                ) : null}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <div aria-live="polite">
        {pending ? <p>{t('common.saving')}</p> : null}
        {outcome === 'review' ? (
          <p role="alert" className="text-sm text-danger">
            {t('settings.devicePreference.unconfirmed')}{' '}
            <a href="/settings/data-saver" className="underline">
              {t('settings.devicePreference.reload')}
            </a>
          </p>
        ) : null}
        {outcome === 'savedReload' ? (
          <p>
            {t('settings.devicePreference.savedReload')}{' '}
            <a href="/settings/data-saver" className="underline">
              {t('settings.devicePreference.reload')}
            </a>
          </p>
        ) : null}
      </div>
    </div>
  );
}
