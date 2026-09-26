'use client';

import { useState, useTransition } from 'react';
import type { Theme } from '@/lib/theme';
import { saveTheme } from '../preferences-actions';

const OPTIONS: { value: Theme; label: string; description: string }[] = [
  { value: 'system', label: 'System', description: 'Match this device’s setting.' },
  { value: 'light', label: 'Light', description: 'Always light.' },
  { value: 'dark', label: 'Dark', description: 'Always dark.' },
];

export function ThemePicker({ initial }: { initial: Theme }) {
  const [theme, setTheme] = useState<Theme>(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const choose = (next: Theme) => {
    const previous = theme;
    setTheme(next);
    setError(null);
    // Applied at once, so the choice is visible before the round trip; the server render after revalidation
    // then agrees. Rolled back if the cookie could not be written.
    if (next === 'system') {
      document.documentElement.removeAttribute('data-theme');
    } else {
      document.documentElement.setAttribute('data-theme', next);
    }
    startTransition(async () => {
      const result = await saveTheme(next);
      if (!result.ok) {
        setTheme(previous);
        setError(result.error ?? 'We could not save that.');
      }
    });
  };

  return (
    <fieldset className="nx-card p-16" disabled={pending}>
      <legend className="sr-only">Theme</legend>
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
              onChange={() => choose(option.value)}
              className="nx-focusable mt-2 h-16 w-16 accent-accent"
            />
            <span>
              <span className="block text-sm font-medium text-text">{option.label}</span>
              <span className="block text-xs text-text-muted">{option.description}</span>
            </span>
          </label>
        ))}
      </div>
      {error ? (
        <p role="alert" className="mt-8 text-sm text-danger">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
