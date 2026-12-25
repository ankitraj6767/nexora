'use client';

import Link from 'next/link';
import { useId, useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import { filterSettings, type SettingsLink } from './settings-search';

export function SettingsSearch({ sections }: { sections: SettingsLink[] }) {
  const t = useT();
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const resultsId = useId();
  const visible = filterSettings(sections, query);
  const searching = query.trim() !== '';

  return (
    <>
      <div role="search" aria-label={t('settings.searchLabel')} className="space-y-8">
        <label htmlFor={inputId} className="block text-sm font-semibold text-text">
          {t('settings.searchLabel')}
        </label>
        <div className="flex flex-wrap items-center gap-8">
          <input
            ref={inputRef}
            id={inputId}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            className="nx-input min-w-0 flex-1"
            placeholder={t('settings.searchPlaceholder')}
            aria-controls={resultsId}
            autoComplete="off"
          />
          {query !== '' && (
            <button
              type="button"
              className="nx-focusable rounded-md px-12 py-8 text-sm font-semibold text-text"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
            >
              {t('settings.searchClear')}
            </button>
          )}
        </div>
      </div>
      <div id={resultsId}>
        <p role="status" className="mb-8 text-sm text-text-muted">
          {searching
            ? visible.length === 0
              ? t('settings.searchEmpty')
              : t('settings.searchResults', { count: visible.length })
            : ''}
        </p>
        {visible.length > 0 && (
          <ul className="nx-card divide-y divide-border">
            {visible.map((section) => (
              <li key={section.href}>
                <Link
                  href={section.href}
                  className="nx-focusable flex items-center justify-between gap-16 p-16 hover:bg-surface-hover"
                >
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-text">{section.label}</span>
                    <span className="mt-2 block text-xs text-text-muted">
                      {section.description}
                    </span>
                  </span>
                  <span
                    aria-hidden="true"
                    className="inline-block shrink-0 text-text-subtle rtl:-scale-x-100"
                  >
                    →
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
