'use client';

import { useState, useTransition } from 'react';
import type {
  AccessibilityPreferences,
  ContrastChoice,
  MotionChoice,
  TextSizeChoice,
} from '@/lib/accessibility';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { saveAccessibility } from '../preferences-actions';

type Key = keyof AccessibilityPreferences;

/** The `<html>` attribute each preference drives, and the value that means "no attribute". */
const ATTRIBUTE: Record<Key, { name: string; none: string }> = {
  motion: { name: 'data-motion', none: 'system' },
  textSize: { name: 'data-text-size', none: 'default' },
  contrast: { name: 'data-contrast', none: 'system' },
};

const GROUPS: {
  key: Key;
  legend: MessageKey;
  options: { value: string; label: MessageKey; description: MessageKey }[];
}[] = [
  {
    key: 'motion',
    legend: 'a11y.motion',
    options: [
      {
        value: 'system' satisfies MotionChoice,
        label: 'a11y.motionSystem',
        description: 'a11y.motionSystemDesc',
      },
      {
        value: 'reduce' satisfies MotionChoice,
        label: 'a11y.motionReduce',
        description: 'a11y.motionReduceDesc',
      },
    ],
  },
  {
    key: 'textSize',
    legend: 'a11y.textSize',
    options: [
      {
        value: 'default' satisfies TextSizeChoice,
        label: 'a11y.textDefault',
        description: 'a11y.textDefaultDesc',
      },
      {
        value: 'large' satisfies TextSizeChoice,
        label: 'a11y.textLarge',
        description: 'a11y.textLargeDesc',
      },
      {
        value: 'larger' satisfies TextSizeChoice,
        label: 'a11y.textLarger',
        description: 'a11y.textLargerDesc',
      },
    ],
  },
  {
    key: 'contrast',
    legend: 'a11y.contrast',
    options: [
      {
        value: 'system' satisfies ContrastChoice,
        label: 'a11y.contrastSystem',
        description: 'a11y.contrastSystemDesc',
      },
      {
        value: 'more' satisfies ContrastChoice,
        label: 'a11y.contrastMore',
        description: 'a11y.contrastMoreDesc',
      },
    ],
  },
];

function apply(key: Key, value: string) {
  const { name, none } = ATTRIBUTE[key];
  if (value === none) {
    document.documentElement.removeAttribute(name);
  } else {
    document.documentElement.setAttribute(name, value);
  }
}

export function AccessibilityForm({ initial }: { initial: AccessibilityPreferences }) {
  const t = useT();
  const [prefs, setPrefs] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const choose = (key: Key, value: string) => {
    const previous = prefs[key];
    setPrefs((current) => ({ ...current, [key]: value }));
    setError(null);
    // Applied at once, rolled back if the cookie could not be written — the ThemePicker pattern.
    apply(key, value);
    startTransition(async () => {
      const result = await saveAccessibility(key, value as never);
      if (!result.ok) {
        apply(key, previous);
        setPrefs((current) => ({ ...current, [key]: previous }));
        setError(result.error ?? t('a11y.saveFailed'));
      }
    });
  };

  return (
    <div className="space-y-16">
      {GROUPS.map((group) => (
        <fieldset key={group.key} className="nx-card p-16" disabled={pending}>
          <legend className="float-start mb-8 w-full text-base font-semibold text-text">
            {t(group.legend)}
          </legend>
          <div className="clear-both space-y-8">
            {group.options.map((option) => (
              <label
                key={option.value}
                className="flex cursor-pointer items-start gap-12 rounded-md p-8 hover:bg-surface-hover"
              >
                <input
                  type="radio"
                  name={group.key}
                  value={option.value}
                  checked={prefs[group.key] === option.value}
                  onChange={() => choose(group.key, option.value)}
                  className="nx-focusable mt-2 h-16 w-16 accent-accent"
                />
                <span>
                  <span className="block text-sm font-medium text-text">{t(option.label)}</span>
                  <span className="block text-xs text-text-muted">{t(option.description)}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      ))}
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
