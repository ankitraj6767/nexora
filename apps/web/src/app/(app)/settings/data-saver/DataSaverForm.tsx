'use client';

import { useState, useTransition } from 'react';
import type { DataSaverChoice } from '@/lib/data-saver';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { saveDataSaver } from '../preferences-actions';

const OPTIONS: { value: DataSaverChoice; label: MessageKey; description: MessageKey }[] = [
  { value: 'system', label: 'dataSaver.system', description: 'dataSaver.systemDesc' },
  { value: 'on', label: 'dataSaver.on', description: 'dataSaver.onDesc' },
  { value: 'off', label: 'dataSaver.off', description: 'dataSaver.offDesc' },
];

/**
 * The three data-saver choices. Saves on selection, like the accessibility choices: the layout re-renders with the
 * new cookie and every video, image and preview on the next screen follows it. Rolled back if the save fails.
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
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const choose = (value: DataSaverChoice) => {
    const previous = choice;
    setChoice(value);
    setError(null);
    startTransition(async () => {
      const result = await saveDataSaver(value);
      if (!result.ok) {
        setChoice(previous);
        setError(result.error ?? t('dataSaver.saveFailed'));
      }
    });
  };

  return (
    <div className="space-y-16">
      <fieldset className="nx-card p-16" disabled={pending}>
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
                onChange={() => choose(option.value)}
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
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}
