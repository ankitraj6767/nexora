'use client';

import { useId, useState } from 'react';

import { useT } from '@/i18n/client';
import {
  MAX_CONTENT_LANGUAGES,
  contentLanguageLabel,
  moveItem,
  toggleContentLanguage,
  type contentLanguageOptions,
} from '@/lib/content-languages';

type Option = ReturnType<typeof contentLanguageOptions>[number];

/**
 * The ordered "languages you read" picker (V1073), shared by Settings → Language and the onboarding language step.
 *
 * An ordered list rather than a set of checkboxes, because order is the preference: the first is the language read
 * most. Each row has move up / move down / remove buttons (real buttons, keyboard-reachable, labelled with the
 * language), and a select plus "Add" appends one of the languages not chosen yet. The select is disabled at the
 * maximum, with the reason said beside it rather than left for the server to refuse.
 */
export function ContentLanguagesField({
  value,
  onChange,
  options,
  disabled = false,
  displayLocale,
  title,
  help,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  options: Option[];
  disabled?: boolean;
  displayLocale: string;
  /** Overrides the settings wording, for onboarding. */
  title?: string;
  help?: string;
}) {
  const t = useT();
  const id = useId();
  const remaining = options.filter((option) => !value.includes(option.value));
  const [adding, setAdding] = useState('');
  const full = value.length >= MAX_CONTENT_LANGUAGES;
  const label = (code: string) =>
    options.find((option) => option.value === code)?.label ??
    contentLanguageLabel(code, displayLocale);

  const add = () => {
    if (!adding) return;
    onChange(toggleContentLanguage(value, adding));
    setAdding('');
  };

  return (
    <fieldset className="space-y-8" aria-describedby={`${id}-help`}>
      <legend className="nx-label">{title ?? t('settings.languagePage.content.title')}</legend>
      <p id={`${id}-help`} className="text-xs text-text-muted">
        {help ?? t('settings.languagePage.content.help')}
      </p>

      {value.length === 0 ? (
        <p className="text-sm text-text-muted">{t('settings.languagePage.content.empty')}</p>
      ) : (
        <ol className="divide-y divide-border rounded-md border border-border">
          {value.map((code, index) => {
            const name = label(code);
            return (
              <li key={code} className="flex items-center gap-8 px-12 py-4">
                <span className="w-20 shrink-0 text-xs text-text-muted" aria-hidden="true">
                  {index + 1}.
                </span>
                <span className="min-w-0 flex-1 truncate text-sm text-text">{name}</span>
                <button
                  type="button"
                  className="nx-btn-ghost min-h-[44px] min-w-[44px] px-8"
                  onClick={() => onChange(moveItem(value, index, -1))}
                  disabled={disabled || index === 0}
                  aria-label={t('settings.languagePage.content.moveUp', { language: name })}
                >
                  <span aria-hidden="true">↑</span>
                </button>
                <button
                  type="button"
                  className="nx-btn-ghost min-h-[44px] min-w-[44px] px-8"
                  onClick={() => onChange(moveItem(value, index, 1))}
                  disabled={disabled || index === value.length - 1}
                  aria-label={t('settings.languagePage.content.moveDown', { language: name })}
                >
                  <span aria-hidden="true">↓</span>
                </button>
                <button
                  type="button"
                  className="nx-btn-ghost min-h-[44px] min-w-[44px] px-8"
                  onClick={() => onChange(value.filter((item) => item !== code))}
                  disabled={disabled}
                  aria-label={t('settings.languagePage.content.remove', { language: name })}
                >
                  <span aria-hidden="true">✕</span>
                </button>
              </li>
            );
          })}
        </ol>
      )}

      <div className="flex flex-wrap items-end gap-8">
        <div className="min-w-0 flex-1">
          <label htmlFor={`${id}-add`} className="text-xs text-text-muted">
            {t('settings.languagePage.content.addLabel')}
          </label>
          <select
            id={`${id}-add`}
            className="nx-input"
            value={adding}
            onChange={(event) => setAdding(event.target.value)}
            disabled={disabled || full}
            aria-describedby={full ? `${id}-max` : undefined}
          >
            <option value="">{t('settings.languagePage.content.choose')}</option>
            {remaining.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          className="nx-btn-secondary min-h-[44px]"
          onClick={add}
          disabled={disabled || full || !adding}
        >
          {t('settings.languagePage.content.add')}
        </button>
      </div>
      {full ? (
        <p id={`${id}-max`} className="text-xs text-text-muted" aria-live="polite">
          {t('settings.languagePage.content.max', { max: MAX_CONTENT_LANGUAGES })}
        </p>
      ) : null}
    </fieldset>
  );
}
